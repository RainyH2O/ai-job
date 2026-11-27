import axios, {AxiosResponse} from 'axios';
import {BossOption} from './bossPlatform';
import {AiPower} from './aiPower';
import {TampermonkeyApi, Tools} from './utils';
import {TechwolfChatProtocol} from '../webSocket/protobuf';
import {isAutomaticReplyEnabled} from './conversationReplyMode';
import {canReplyToConversation, ChatConversation, getLoadedConversations, isIncomingReplyMessage, isResumeRequestMessage, isSameLastMessage, ManualReplyQueue} from './manualReply';

const storageKey = 'manualReplyProcessed';
const queue = new ManualReplyQueue(TampermonkeyApi.GmGetValue(storageKey, {}),
    processed => TampermonkeyApi.GmSetValue(storageKey, processed));

export function getSelectedConversation(): ChatConversation | undefined {
    const element = document.querySelector('.friend-content.selected')?.closest('.friend-content-warp');
    return (element as any)?.__vue__?.$props?.source;
}

async function loadReplyContext(source: ChatConversation, canReply: () => boolean): Promise<TechwolfChatProtocol | undefined> {
    const messages = new Map<string, TechwolfChatProtocol['messages'][number]>();
    const selfUid = String(Tools.window._PAGE.uid);
    let maxMsgId: string | number = 0;
    let page = 1;
    while (canReply()) {
        const response: AxiosResponse<{code: number; zpData?: {messages: TechwolfChatProtocol['messages'];
            hasMore?: boolean; minMsgId?: string | number}}> = await axios.get('https://www.zhipin.com/wapi/zpchat/geek/historyMsg', {
            params: {bossId: source.encryptBossId, src: source.friendSource, securityId: source.securityId,
                gid: source.gid, groupId: source.gid, maxMsgId, page, c: 20},
            headers: {Zp_token: Tools.getCookieValue('bst')}, timeout: 15000
        });
        if (!canReply()) return;
        const history = response.data?.zpData;
        if (response.data?.code !== 0 || !Array.isArray(history?.messages)) {
            throw new Error('无法读取完整聊天历史，请重试');
        }
        for (const message of history.messages as TechwolfChatProtocol['messages']) {
            const from = String(message.from?.uid), to = String(message.to?.uid);
            if (!((from === String(source.uid) && to === selfUid) || (from === selfUid && to === String(source.uid)))) continue;
            if (!message.mid || BigInt(message.mid) > BigInt(source.lastMsgId)) continue;
            messages.set(String(message.mid), message);
        }
        const ordered = Array.from(messages.values()).sort((left, right) =>
            BigInt(left.mid!) < BigInt(right.mid!) ? -1 : BigInt(left.mid!) > BigInt(right.mid!) ? 1 : 0);
        let lastSelf = -1;
        ordered.forEach((message, index) => {
            if (String(message.from.uid) === selfUid && message.type !== 4
                && !(message.body.type === 1 && message.body.templateId === 3)) lastSelf = index;
        });
        if (lastSelf >= 0 || !(history.hasMore ?? history.messages.length >= 19)) {
            return {type: 1, messages: ordered.slice(lastSelf + 1)};
        }
        const next: string | number | undefined = history.minMsgId || ordered[0]?.mid;
        if (!next || BigInt(next) <= 0 || (maxMsgId && BigInt(next) >= BigInt(maxMsgId))) {
            throw new Error('聊天历史分页未前进，无法读取完整上下文，请重试');
        }
        maxMsgId = String(next);
        page++;
    }
}

export async function replyToConversation(source: ChatConversation): Promise<'processed' | 'skipped'> {
    const original = {...source};
    return queue.run(original, async () => {
        const canReply = () => !isAutomaticReplyEnabled(original.uid) && isSameLastMessage(original,
            getLoadedConversations(document).find(item => String(item.uid) === String(original.uid)));
        if (!canReply()) return false;
        const protocol = await loadReplyContext(original, canReply);
        if (!protocol) return false;
        const message = protocol.messages.find(item => String(item.mid) === String(original.lastMsgId));
        if (!message || !isIncomingReplyMessage(message, original, Tools.window._PAGE.uid)) return false;
        if (!canReply()) return false;
        const boss = new BossOption();
        const info = await boss.getBossUserInfoByBossId(Number(original.uid));
        if (!info || !canReply()) return false;
        if (!isResumeRequestMessage(message)) await AiPower.updateAskStatus(BossOption.buildJobKey(info), false);
        return boss.handlerBossMessage({type: protocol.type, messages: [message]}, Number(original.uid),
            message.body.dialog?.text || message.body.text, 'transport=manual;lastIsSelf=false;senderVerified=true', canReply,
            protocol.messages.filter(item => String(item.from.uid) === String(original.uid) && [1, 3].includes(item.type || 0)
                && !(item.body.type === 1 && item.body.templateId === 3))
                .map(item => item.body.dialog?.text || item.body.text || '[对方发送了非文本消息，内容无法读取]')
                .join('\n'));
    });
}

export function getPendingConversations(): ChatConversation[] {
    return getLoadedConversations(document).filter(canReplyToConversation)
        .filter(source => !isAutomaticReplyEnabled(source.uid)).map(source => ({...source}));
}
