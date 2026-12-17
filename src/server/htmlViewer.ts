import { inject } from 'inversify';
import * as path from 'path';
import * as querystring from 'query-string';
import { Disposable, env, Uri, ViewColumn, Webview, WebviewPanel, workspace } from 'vscode';
import { window } from 'vscode';
import { ICommandManager } from '../application/types';
import { IServiceContainer } from '../ioc/types';
import { BranchSelection, IGitServiceFactory } from '../types';
import { ApiController } from './apiController';

export class HtmlViewer {
    private readonly disposable: Disposable[] = [];
    private readonly commandManager: ICommandManager;
    private readonly htmlView: Map<string, WebviewPanel>;
    private readonly controllers: Map<WebviewPanel, ApiController>;
    private reusablePanel?: { panel: WebviewPanel; controller: ApiController };
    constructor(
        @inject(IServiceContainer) private serviceContainer: IServiceContainer,
        @inject(IGitServiceFactory) private gitServiceFactory: IGitServiceFactory,
        private extensionPath: string,
    ) {
        this.htmlView = new Map<string, WebviewPanel>();
        this.controllers = new Map<WebviewPanel, ApiController>();
        this.commandManager = serviceContainer.get<ICommandManager>(ICommandManager);
        this.disposable.push(this.commandManager.registerCommand('previewHtml', this.onPreviewHtml));
    }

    public dispose() {
        this.controllers.forEach(controller => controller.dispose());
        this.disposable.forEach(disposable => disposable.dispose());
    }
    private onPreviewHtml = (uri: string, column: ViewColumn, title: string, fileName?: string) => {
        this.createHtmlView(Uri.parse(uri), column, title, fileName).catch(error => {
            window.showErrorMessage(error instanceof Error ? error.message : String(error));
        });
    };
    private async createHtmlView(uri: Uri, column: ViewColumn, title: string, fileName?: string) {
        if (this.htmlView.has(uri.toString())) {
            // skip recreating a webview, when already exist
            // and reveal it in tab view
            const webviewPanel = this.htmlView.get(uri.toString());
            if (webviewPanel) {
                webviewPanel.reveal();
            }

            return;
        }

        const query = querystring.parse(uri.query.toString().replace(/&amp;/g, '%26'), { decode: false });
        const root: string = decodeURIComponent(query.root!.toString());
        const file: string = decodeURIComponent(query.file!.toString());
        const line: number | undefined = query.line ? parseInt(query.line.toString()) : undefined;

        const gitService = await this.gitServiceFactory.getServiceByRoot(root);
        const reuseHistoryPanel = workspace.getConfiguration('gitHistory').get<boolean>('reuseHistoryPanel', true);

        let webviewPanel: WebviewPanel;
        if (reuseHistoryPanel && this.reusablePanel) {
            webviewPanel = this.reusablePanel.panel;
            this.reusablePanel.controller.dispose();
            this.controllers.delete(webviewPanel);
            for (const [key, panel] of this.htmlView) {
                if (panel === webviewPanel) {
                    this.htmlView.delete(key);
                }
            }
            webviewPanel.title = title;
            webviewPanel.reveal();
        } else {
            webviewPanel = window.createWebviewPanel('gitLog', title, column, {
                enableScripts: true,
                retainContextWhenHidden: true,
            });
            webviewPanel.iconPath = {
                dark: Uri.file(`${this.extensionPath}/images/icon-dark.svg`),
                light: Uri.file(`${this.extensionPath}/images/icon-light.svg`),
            };
            webviewPanel.onDidDispose(() => {
                for (const [key, panel] of this.htmlView) {
                    if (panel === webviewPanel) {
                        this.htmlView.delete(key);
                    }
                }
                const controller = this.controllers.get(webviewPanel);
                if (controller) {
                    controller.dispose();
                    this.controllers.delete(webviewPanel);
                }
                if (this.reusablePanel && this.reusablePanel.panel === webviewPanel) {
                    this.reusablePanel = undefined;
                }
            });
        }
        this.htmlView.set(uri.toString(), webviewPanel);

        const controller = new ApiController(
            webviewPanel.webview,
            gitService,
            this.serviceContainer,
            this.commandManager,
        );
        this.controllers.set(webviewPanel, controller);
        if (reuseHistoryPanel) {
            this.reusablePanel = { panel: webviewPanel, controller };
        }

        let branchName = gitService.getCurrentBranch();
        let branchSelection = BranchSelection.Current;

        // check if the current branch is detached
        const detached = gitService.getDetachedHash();
        if (!branchName && detached) {
            branchSelection = BranchSelection.Detached;
            branchName = detached;
        }

        const settings = {
            id: root,
            branchName,
            file,
            line,
            branchSelection,
        };

        webviewPanel.webview.html = this.getHtmlContent(webviewPanel.webview, settings, fileName);
    }

    private getRelativeResource(webview: Webview, relativePath: string) {
        // @ts-ignore
        return webview.asWebviewUri(Uri.file(path.join(this.extensionPath, relativePath)));
    }

    private getHtmlContent(webview, settings, fileName?: string) {
        const config = workspace.getConfiguration('gitHistory');
        return `<!DOCTYPE html>
        <html>
            <head>
                <style type="text/css"> html, body{ height:100%; width:100%; overflow:hidden; padding:0;margin:0; }</style>
                <meta http-equiv="Content-Security-Policy" content="default-src 'self' http://localhost:* http://127.0.0.1:* vscode-resource: 'unsafe-inline' 'unsafe-eval'; img-src * vscode-resource:" />
                <link rel='stylesheet' type='text/css' href='${this.getRelativeResource(
                    webview,
                    'dist/browser/bundle.css',
                )}' />
            <title>Git History</title>
            <script type="text/javascript">
                window['vscode'] = acquireVsCodeApi();
                window['extensionPath'] = ${JSON.stringify(this.getRelativeResource(webview, '').toString())};
                window['configuration'] = ${JSON.stringify(config)};
                window['settings'] = ${JSON.stringify(settings)};
                window['locale'] = '${env.language}';
                window['fileName'] = '${fileName}';
            </script>
            </head>
            <body>
                <div id="root"></div>
                <script src="${this.getRelativeResource(webview, 'dist/browser/bundle.js')}"></script>
            </body>
        </html>`;
    }
}
