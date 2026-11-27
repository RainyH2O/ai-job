import {UserStore} from '../stores';
import {Tools} from './utils';

const manualConversations = new Set<string>();
const conversationRevisions = new Map<string, number>();
const conversationKey = (bossId: number | string) => `${Tools.window._PAGE.uid}:${bossId}`;

export function getConversationReplyRevision(bossId: number | string): number {
    return conversationRevisions.get(conversationKey(bossId)) || 0;
}

export function isConversationManual(bossId: number | string): boolean {
    return manualConversations.has(conversationKey(bossId));
}

export function setConversationManual(bossId: number | string, manual: boolean): void {
    conversationRevisions.set(conversationKey(bossId), getConversationReplyRevision(bossId) + 1);
    if (manual) manualConversations.add(conversationKey(bossId));
    else manualConversations.delete(conversationKey(bossId));
}

export function isAutomaticReplyEnabled(bossId: number | string): boolean {
    return !!UserStore().user.aiSeatStatus && !isConversationManual(bossId);
}
