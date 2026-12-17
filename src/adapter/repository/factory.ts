import * as fs from 'fs-extra';
import { inject, injectable } from 'inversify';
import * as path from 'path';
import { Disposable, QuickPickItem, Uri } from 'vscode';
import { IApplicationShell } from '../../application/types';
import { IServiceContainer } from '../../ioc/types';
import { IGitService, IGitServiceFactory } from '../../types';
import { IGitCommandExecutor } from '../exec';
import { ILogParser } from '../parsers/types';
import { Git } from './git';
import { API } from './git.d';
import { IGitArgsService } from './types';
import { IWorkspaceService } from '../../application/types/workspace';
import { Repository } from './git.d';

@injectable()
export class GitServiceFactory implements IGitServiceFactory {
    private readonly gitServices = new Map<string, { repository: Repository; service: IGitService }>();
    private readonly gitApi: Promise<API>;
    private repoIndex: number;
    private workspace: IWorkspaceService;

    constructor(
        @inject(IGitCommandExecutor) private gitCmdExecutor: IGitCommandExecutor,
        @inject(ILogParser) private logParser: ILogParser,
        @inject(IGitArgsService) private gitArgsService: IGitArgsService,
        @inject(IServiceContainer) private serviceContainer: IServiceContainer,
    ) {
        this.workspace = this.serviceContainer.get<IWorkspaceService>(IWorkspaceService);
        this.gitApi = this.gitCmdExecutor.gitApi;
        this.repoIndex = -1;
    }

    public async getServiceByRoot(root: string): Promise<IGitService> {
        const gitApi = await this.gitApi;
        const repository = gitApi.repositories.find(x => this.pathsMatch(x.rootUri.fsPath, root));
        if (!repository) {
            throw new Error(`Unable to locate the Git repository at '${root}'.`);
        }
        return this.getGitService(repository);
    }

    public async repositoryPicker(): Promise<void> {
        if (this.repoIndex > -1) {
            return;
        }

        const app = this.serviceContainer.get<IApplicationShell>(IApplicationShell);
        const pickList: QuickPickItem[] = [];
        const gitApi = await this.gitApi;
        gitApi.repositories.forEach(x => {
            pickList.push({
                label: path.basename(x.rootUri.path),
                detail: x.rootUri.path,
                description: x.state.HEAD!.name,
            });
        });

        const options = {
            canPickMany: false,
            matchOnDescription: false,
            matchOnDetail: true,
            placeHolder: 'Select a Git Repository',
        };
        const selectedItem = await app.showQuickPick(pickList, options);
        if (selectedItem) {
            this.repoIndex = gitApi.repositories.findIndex(x => x.rootUri.path === selectedItem.detail);
        }
    }

    public async createGitService(resource?: Uri | string): Promise<IGitService> {
        const resourceUri = typeof resource === 'string' ? Uri.file(resource) : resource;
        const gitApi = await this.gitApi;

        if (resourceUri) {
            let repository = this.findRepositoryForResource(gitApi.repositories, resourceUri.fsPath);
            if (!repository) {
                repository = await this.waitForRepository(gitApi, resourceUri.fsPath);
            }
            if (!repository) {
                throw new Error(`The resource '${resourceUri.fsPath}' is not part of any opened Git repository.`);
            }
            this.repoIndex = gitApi.repositories.indexOf(repository);
            return this.getGitService(repository);
        }

        if (this.workspace.getConfiguration('gitHistory').get<boolean>('alwaysPromptRepositoryPicker', false)) {
            this.repoIndex = -1;
        }

        if (this.repoIndex === -1 && gitApi.repositories.length === 1) {
            this.repoIndex = 0;
        } else {
            const currentIndex = gitApi.repositories.findIndex(x => x.ui.selected);
            // show repository picker
            if (this.repoIndex === -1) {
                await this.repositoryPicker();
            } else if (currentIndex > -1 && currentIndex !== this.repoIndex) {
                this.repoIndex = currentIndex;
            }
        }

        const repository = gitApi.repositories[this.repoIndex];
        if (!repository) {
            throw new Error('No Git repository is selected.');
        }

        return this.getGitService(repository);
    }

    private getGitService(repository: Repository): IGitService {
        const key = this.resolvePath(repository.rootUri.fsPath);
        const cached = this.gitServices.get(key);
        if (cached && cached.repository === repository) {
            return cached.service;
        }

        const service = new Git(
            repository,
            this.serviceContainer,
            this.gitCmdExecutor,
            this.logParser,
            this.gitArgsService,
        );
        this.gitServices.set(key, { repository, service });
        return service;
    }

    private findRepositoryForResource(repositories: Repository[], resourcePath: string): Repository | undefined {
        const resolvedResourcePath = this.resolvePath(resourcePath);
        let matchedRepository: Repository | undefined;
        let matchedRootLength = -1;

        for (const repository of repositories) {
            const root = this.resolvePath(repository.rootUri.fsPath);
            if (root.length > matchedRootLength && this.isPathWithin(resolvedResourcePath, root)) {
                matchedRepository = repository;
                matchedRootLength = root.length;
            }
        }

        return matchedRepository;
    }

    private waitForRepository(gitApi: API, resourcePath: string): Promise<Repository | undefined> {
        const timeoutMs = 1500;
        return new Promise(resolve => {
            let finished = false;
            const disposables: Disposable[] = [];
            const finish = () => {
                if (finished) {
                    return;
                }
                finished = true;
                clearTimeout(timer);
                disposables.forEach(disposable => disposable.dispose());
                resolve(this.findRepositoryForResource(gitApi.repositories, resourcePath));
            };

            disposables.push(
                gitApi.onDidOpenRepository(() => {
                    if (this.findRepositoryForResource(gitApi.repositories, resourcePath)) {
                        finish();
                    }
                }),
                gitApi.onDidChangeState(() => {
                    if (this.findRepositoryForResource(gitApi.repositories, resourcePath)) {
                        finish();
                    }
                }),
            );
            const timer = setTimeout(finish, timeoutMs);

            if (this.findRepositoryForResource(gitApi.repositories, resourcePath)) {
                finish();
            }
        });
    }

    private pathsMatch(left: string, right: string): boolean {
        return this.resolvePath(left) === this.resolvePath(right);
    }

    private isPathWithin(resourcePath: string, rootPath: string): boolean {
        const relativePath = path.relative(rootPath, resourcePath);
        return (
            relativePath === '' ||
            (relativePath !== '..' && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath))
        );
    }

    private resolvePath(targetPath: string): string {
        let currentPath = path.normalize(targetPath);
        const nonExistingSegments: string[] = [];
        while (true) {
            try {
                return path.join(fs.realpathSync(currentPath), ...nonExistingSegments.reverse());
            } catch {
                const parentPath = path.dirname(currentPath);
                if (parentPath === currentPath) {
                    return path.normalize(targetPath);
                }
                nonExistingSegments.push(path.basename(currentPath));
                currentPath = parentPath;
            }
        }
    }
}
