const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

const source = fs.readFileSync(__dirname + '/../src/platform/replyReview.ts', 'utf8');
const compiled = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022}}).outputText;

function setup(onConfirm = async () => true) {
    const notices = [], dialogs = [], messages = [], errors = [];
    const modules = {
        'element-plus': {
            ElNotification(options) {
                const notice = {options, closed: false, close() {
                    if (notice.closed) return;
                    notice.closed = true;
                    options.onClose?.();
                }};
                notices.push(notice);
                return notice;
            },
            ElMessage: message => messages.push(message),
            ElMessageBox: {prompt(question, title, options) {
                return new Promise((resolve, reject) => {
                    const instance = {inputValue: options.inputValue, confirmButtonLoading: false};
                    const dialog = {question, title, options, instance, closed: false,
                        async act(action) {
                            const done = () => {
                                dialog.closed = true;
                                if (action === 'confirm') resolve({value: instance.inputValue});
                                else reject(action);
                            };
                            if (action === 'confirm' && options.inputValidator?.(instance.inputValue) !== true) return;
                            if (options.beforeClose) await options.beforeClose(action, instance, done);
                            else done();
                        }};
                    dialogs.push(dialog);
                });
            }}
        },
        '../logging': {default: {error: (...args) => errors.push(args)}}
    };
    const exports = {};
    vm.runInNewContext(compiled, {exports, queueMicrotask, require: name => modules[name]});
    exports.showReplyReview('HR', '什么时候能入职？', '我预计下周可以入职。', onConfirm);
    return {notices, dialogs, messages, errors};
}

test('unresolved review notifications stay visible and return after an Escape dismissal', async () => {
    const {notices} = setup();
    assert.equal(notices[0].options.duration, 0);
    assert.equal(notices[0].options.showClose, false);
    notices[0].close();
    await Promise.resolve();
    assert.equal(notices.length, 2);
    assert.equal(notices[1].closed, false);
});

test('review opens with the AI draft filled in and cannot close implicitly', async () => {
    const {notices, dialogs} = setup();
    const reviewing = notices[0].options.onClick();
    const dialog = dialogs[0];
    assert.equal(dialog.instance.inputValue, '我预计下周可以入职。');
    assert.equal(dialog.options.inputType, 'textarea');
    assert.equal(dialog.options.showClose, false);
    assert.equal(dialog.options.closeOnPressEscape, false);
    assert.equal(dialog.options.closeOnClickModal, false);
    assert.equal(dialog.options.closeOnHashChange, false);
    await dialog.act('close');
    assert.equal(dialog.closed, false);
    await dialog.act('cancel');
    await reviewing;
});

test('edited text is sent once and both windows stay open until sending succeeds', async () => {
    let finish;
    const sent = [];
    const {notices, dialogs} = setup(reply => {
        sent.push(reply);
        if (sent.length > 1) return Promise.resolve(true);
        return new Promise(resolve => {finish = resolve;});
    });
    const reviewing = notices[0].options.onClick();
    const dialog = dialogs[0];
    dialog.instance.inputValue = ' 修改后：下周三入职。 ';
    const sending = dialog.act('confirm');
    assert.equal(dialog.closed, false);
    assert.equal(dialog.instance.confirmButtonLoading, true);
    assert.deepEqual(sent, ['修改后：下周三入职。']);
    await dialog.act('confirm');
    await dialog.act('cancel');
    assert.equal(sent.length, 1);
    assert.equal(dialog.closed, false);
    assert.equal(notices[0].closed, false);
    finish(true);
    await sending;
    await reviewing;
    await Promise.resolve();
    assert.equal(dialog.closed, true);
    assert.equal(notices[0].closed, true);
    assert.equal(notices.length, 1);
    await dialog.act('confirm');
    assert.equal(sent.length, 1);
});

test('failed sends preserve the editor and edits, show the error and allow retry', async () => {
    let attempts = 0;
    const {notices, dialogs, messages, errors} = setup(async reply => {
        assert.equal(reply, '已编辑的草稿');
        if (++attempts === 1) throw new Error('offline');
        return true;
    });
    const reviewing = notices[0].options.onClick();
    const dialog = dialogs[0];
    dialog.instance.inputValue = '已编辑的草稿';
    await dialog.act('confirm');
    await Promise.resolve();
    assert.equal(dialog.closed, false);
    assert.equal(notices[0].closed, false);
    assert.equal(dialog.instance.inputValue, '已编辑的草稿');
    assert.equal(dialog.instance.confirmButtonLoading, false);
    assert.ok(messages.some(message => /offline/.test(message.message)));
    assert.equal(errors.length, 1);
    await dialog.act('confirm');
    await reviewing;
    assert.equal(attempts, 2);
});

test('an invalidated conversation keeps the review until the user explicitly skips it', async () => {
    let sends = 0;
    const {notices, dialogs, messages} = setup(async () => {sends++; return false;});
    const reviewing = notices[0].options.onClick();
    const dialog = dialogs[0];
    await dialog.act('confirm');
    await Promise.resolve();
    assert.equal(dialog.closed, false);
    assert.equal(notices[0].closed, false);
    assert.ok(messages.some(message => /新消息|已回复/.test(message.message)));
    assert.equal(dialog.options.cancelButtonText, '跳过本条');
    await dialog.act('cancel');
    await reviewing;
    await Promise.resolve();
    assert.equal(sends, 1);
    assert.equal(dialog.closed, true);
    assert.equal(notices[0].closed, true);
    assert.equal(notices.length, 1);
});

test('empty replies are not sent and clicking the notice again does not open another editor', async () => {
    let sends = 0;
    const {notices, dialogs} = setup(async () => {sends++; return true;});
    const reviewing = notices[0].options.onClick();
    await notices[0].options.onClick();
    assert.equal(dialogs.length, 1);
    dialogs[0].instance.inputValue = ' \n ';
    await dialogs[0].act('confirm');
    assert.equal(sends, 0);
    assert.equal(dialogs[0].closed, false);
    await dialogs[0].act('cancel');
    await reviewing;
    assert.equal(notices[0].closed, true);
});
