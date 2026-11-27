const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

test('runtime records refresh while open, show newest records first and stop refreshing on unmount', () => {
    const source = fs.readFileSync(__dirname + '/../src/components/ui/RunRecord.vue', 'utf8')
        .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
    const compiled = ts.transpileModule(source + '\nexport {logs};',
        {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
    const records = [{message: 'old'}], timers = [], mounts = [], unmounts = [], cleared = [];
    const modules = {
        vue: {ref: value => ({value}), watch() {}, onMounted: callback => mounts.push(callback),
            onUnmounted: callback => unmounts.push(callback)},
        '../../logging/record': {LogRecorder: class {
            getLogs() {return records.slice();}
            getLogCount() {return records.length;}
        }}
    };
    const exports = {};
    vm.runInNewContext(compiled, {exports, require: name => modules[name],
        setInterval: callback => {timers.push(callback); return timers.length;},
        clearInterval: timer => cleared.push(timer)});
    mounts.forEach(callback => callback());
    assert.equal(timers.length, 1);
    records.push({message: 'AI reply failed'});
    timers[0]();
    assert.equal(exports.logs.value[0].message, 'AI reply failed');
    unmounts.forEach(callback => callback());
    assert.deepEqual(cleared, [1]);
});
