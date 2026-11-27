import {LogRecorder} from '../logging/record';

export type ReplyState = 'waiting' | 'working' | 'sending' | 'review' | 'sent' | 'skipped' | 'failed';

const activities = new Map<string, {bossId: number | string; state: ReplyState; detail: string; dueAt?: number}>();
const recorder = new LogRecorder('AI回复');

export function setReplyActivity(bossId: number | string, state: ReplyState, detail: string, dueAt?: number, taskId = ''): void {
    const key = `${bossId}:${taskId}`;
    activities.delete(key);
    activities.set(key, {bossId, state, detail, dueAt});
    if (activities.size > 100) activities.delete(activities.keys().next().value!);
    const message = `【AI回复】联系人 ${bossId}：${detail}`
        + (dueAt ? `；计划执行时间 ${new Date(dueAt).toLocaleTimeString()}` : '');
    if (state === 'failed') recorder.error(message);
    else recorder.info(message);
}

export function getReplyActivityText(now = Date.now()): string {
    const entries = Array.from(activities.entries());
    const active = entries.filter(([, activity]) => ['waiting', 'working', 'sending'].includes(activity.state));
    const visible = active.length ? active : entries.slice(-1);
    return visible.slice(0, 3).map(([, activity]) => {
        const remaining = activity.dueAt ? Math.max(0, Math.ceil((activity.dueAt - now) / 1000)) : undefined;
        return `联系人 ${activity.bossId}：${activity.detail}` + (remaining === undefined ? ''
            : remaining > 0 ? `，剩余 ${remaining} 秒` : '，即将执行（后台页面可能延后）');
    }).join('；') + (active.length > 3 ? `；共 ${active.length} 个回复任务处理中` : '');
}
