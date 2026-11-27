import {ElMessageBox, ElNotification, ElMessage} from 'element-plus';
import logger from '../logging';

export function showReplyReview(contactName: string, question: string, draft: string,
                                onConfirm: (reply: string) => void | boolean | Promise<void | boolean>, onSkip?: () => void): void {
    let reviewing = false;
    let handled = false;
    let sending = false;
    const createNotice = (): ReturnType<typeof ElNotification> => ElNotification({
        type: 'warning',
        title: '待人工审阅',
        duration: 0,
        showClose: false,
        message: `${contactName}：${question}\n点击此提醒审阅并回复。`,
        onClose: () => {
            // Element Plus 通知仍会响应 Esc，未处理时恢复提醒。
            if (!handled) queueMicrotask(() => {
                if (!handled) notice = createNotice();
            });
        },
        onClick: async () => {
            if (reviewing || handled) return;
            reviewing = true;
            try {
                await ElMessageBox.prompt(question, `审阅后回复 · ${contactName}`, {
                    inputType: 'textarea',
                    inputValue: draft,
                    inputPlaceholder: draft.trim() ? '核对后填写或修改回复内容' : 'AI未提供草稿，请填写需要发送的回复',
                    inputValidator: value => !!value?.trim() || '回复不能为空',
                    confirmButtonText: '发送',
                    cancelButtonText: '跳过本条',
                    showClose: false,
                    closeOnClickModal: false,
                    closeOnPressEscape: false,
                    closeOnHashChange: false,
                    beforeClose: async (action, instance, done) => {
                        if (sending || handled) return;
                        if (action === 'cancel') {
                            onSkip?.();
                            handled = true;
                            notice.close();
                            done();
                            return;
                        }
                        if (action !== 'confirm') return;
                        sending = true;
                        instance.confirmButtonLoading = true;
                        try {
                            if (await onConfirm(instance.inputValue.trim()) === false) {
                                ElMessage({type: 'warning', message: '会话已有新消息、你已回复或坐席已暂停，旧草稿未发送；可跳过本条审核。'});
                                return;
                            }
                            handled = true;
                            notice.close();
                            done();
                        } catch (error: any) {
                            logger.error('人工审阅回复失败', error);
                            ElMessage({type: 'error', message: `发送失败，草稿已保留，可重试：${error?.message || String(error)}`});
                        } finally {
                            sending = false;
                            instance.confirmButtonLoading = false;
                        }
                    },
                });
            } catch (action) {
                if (action !== 'cancel' && action !== 'close') {
                    logger.error('人工审阅回复失败', action);
                }
            } finally {
                reviewing = false;
            }
        },
    });
    let notice = createNotice();
}
