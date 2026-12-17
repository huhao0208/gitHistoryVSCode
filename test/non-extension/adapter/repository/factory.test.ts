import { expect } from 'chai';
import * as fs from 'fs-extra';
import * as os from 'os';
import * as path from 'path';

jest.mock(
    'vscode',
    () => ({
        Uri: {
            file: (targetPath: string) => ({ fsPath: targetPath }),
        },
    }),
    { virtual: true },
);

jest.mock('../../../../src/adapter/repository/git', () => ({
    Git: jest.fn().mockImplementation((repository: any) => ({
        getGitRoot: () => repository.rootUri.fsPath,
    })),
}));

import { GitServiceFactory } from '../../../../src/adapter/repository/factory';

describe('Repository factory', () => {
    let rootPath: string;
    let repositories: any[];
    let factory: GitServiceFactory;

    beforeEach(() => {
        rootPath = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-history-factory-')));
        const shopping = path.join(rootPath, 'shopping');
        const shoppingVoice = path.join(rootPath, 'shopping-voice-h5');
        const standalone = path.join(rootPath, 'standalone');
        fs.mkdirpSync(path.join(shopping, 'src'));
        fs.mkdirpSync(shoppingVoice);
        fs.mkdirpSync(path.join(standalone, 'nested', 'src'));
        fs.writeFileSync(path.join(shopping, 'src', 'index.vue'), '');

        repositories = [
            { rootUri: { fsPath: shopping } },
            { rootUri: { fsPath: shoppingVoice } },
            { rootUri: { fsPath: standalone } },
            { rootUri: { fsPath: path.join(standalone, 'nested') } },
        ];

        const noopEvent = () => ({ dispose: () => undefined });
        const gitApi = Promise.resolve({
            repositories,
            onDidOpenRepository: noopEvent,
            onDidChangeState: noopEvent,
        });
        const gitCmdExecutor = { gitApi } as any;
        const workspace = { getConfiguration: () => ({ get: () => false }) } as any;
        const serviceContainer = { get: () => workspace } as any;
        factory = new GitServiceFactory(gitCmdExecutor, {} as any, {} as any, serviceContainer);
    });

    afterEach(() => {
        fs.removeSync(rootPath);
    });

    test('Matches repository by path boundary instead of string prefix', async () => {
        const service = await factory.createGitService(path.join(rootPath, 'shopping-voice-h5', 'index.ts'));
        expect(service.getGitRoot()).to.equal(path.join(rootPath, 'shopping-voice-h5'));
    });

    test('Matches the deepest repository for nested repositories', async () => {
        const service = await factory.createGitService(path.join(rootPath, 'standalone', 'nested', 'src', 'a.ts'));
        expect(service.getGitRoot()).to.equal(path.join(rootPath, 'standalone', 'nested'));
    });

    test('Matches files that no longer exist inside a repository', async () => {
        const service = await factory.createGitService(path.join(rootPath, 'standalone', 'deleted.ts'));
        expect(service.getGitRoot()).to.equal(path.join(rootPath, 'standalone'));
    });

    test('Throws instead of reusing a stale repository for resources outside any repository', async () => {
        let error: Error | undefined;
        try {
            await factory.createGitService(path.join(rootPath, 'not-a-repo', 'file.ts'));
        } catch (ex) {
            error = ex as Error;
        }
        expect(error).to.be.instanceOf(Error);
        expect(error!.message).to.contain('not part of any opened Git repository');
    });
});
