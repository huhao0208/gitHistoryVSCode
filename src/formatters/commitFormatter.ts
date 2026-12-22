import { injectable } from 'inversify';
import { EOL } from 'os';
import { LogEntry } from '../types';
import { ICommitViewFormatter } from './types';

@injectable()
export class CommitViewFormatter implements ICommitViewFormatter {
    public format(item: LogEntry): string {
        const sb: string[] = [];

        if (item.hash && item.hash.full) {
            sb.push(`sha1：${item.hash.full}`);
        }
        if (item.author) {
            sb.push(this.formatAuthor(item));
        }
        if (item.author && item.author.date) {
            const authorDate = item.author.date.toLocaleString();
            sb.push(`作者日期：${authorDate}`);
        }
        if (item.committer) {
            sb.push(`提交者：${item.committer.name} <${item.committer.email}>`);
        }
        if (item.committer && item.committer.date) {
            const committerDate = item.committer.date.toLocaleString();
            sb.push(`提交日期：${committerDate}`);
        }
        if (item.subject) {
            sb.push(`主题：${item.subject}`);
        }
        if (item.body) {
            sb.push(`正文：${item.body}`);
        }
        if (item.notes) {
            sb.push(`备注：${item.notes}`);
        }

        return sb.join(EOL);
    }
    public formatAuthor(logEntry: LogEntry): string {
        return `作者：${logEntry.author!.name} <${logEntry.author!.email}>`;
    }
}
