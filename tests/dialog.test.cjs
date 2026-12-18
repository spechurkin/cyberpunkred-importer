const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('scripts/module.js', 'utf8').replace(/^import .*;\s*$/gm, '');

function fixture(loadCharacter, split = false, options = {}) {
    const listeners = {};
    const elements = {
        '.character-import-code': {value: '', addEventListener: (event, fn) => { listeners.input = fn; }},
        '.character-import-name': {textContent: '', classList: {add() {}, remove() {}}},
        '.character-import-message': {innerHTML: ''},
        '.character-import-submit': {disabled: true, addEventListener: (event, fn) => { listeners.click = fn; }}
    };
    const content = {querySelector: selector => elements[selector] || null};
    class Element {}
    const html = options.element ? Object.assign(new Element(), content) : split ? [{querySelector: () => null}, content] : [content];
    let active;
    class Dialog {
        constructor(data, options) { this.data = data; this.options = options; active = this; }
        activateListeners() {}
        render() { this.activateListeners(html); }
        async close() { this.closed = true; this.data.close(); }
    }
    const context = {
        Dialog, Element, loadCharacter,
        Hooks: {on() {}}, window: options.noQuickInsert ? {} : {QuickInsert: {}},
        game: {i18n: {localize: key => key, format: (_, data) => data.name}, settings: {get: () => ({})}},
        console: {error() {}, info() {}, warn() {}}
    };
    vm.createContext(context);
    vm.runInContext(source, context);
    const imports = [];
    context.importCharacter = async (data, actor) => imports.push({data, actor});
    const actor = {type: 'character'};
    context.startImport({actor});
    return {elements, listeners, dialog: active, imports, actor};
}

test('native element root initializes and displays missing Quick Insert warning', async () => {
    const f = fixture(async () => ({version: 2, name: 'Morgan'}), false, {element: true, noQuickInsert: true});
    await enter(f, 'ABC123');
    assert.equal(f.elements['.character-import-submit'].disabled, false);
    assert.match(f.elements['.character-import-message'].innerHTML, /QuickInsertRequired/);
});

test('changing a loaded code immediately clears the previous character', async () => {
    let resolveSecond;
    const f = fixture(code => code === 'ABC123' ? Promise.resolve({version: 2, name: 'Morgan'}) : new Promise(resolve => { resolveSecond = resolve; }));
    await enter(f, 'ABC123');
    const second = enter(f, 'DEF456');
    assert.equal(f.dialog.characterData, undefined);
    assert.equal(f.elements['.character-import-submit'].disabled, true);
    await f.listeners.click();
    assert.equal(f.imports.length, 0);
    resolveSecond({version: 2, name: 'New'});
    await second;
    assert.equal(f.dialog.characterData.name, 'New');
});

async function enter(f, code) {
    f.elements['.character-import-code'].value = code;
    await f.listeners.input({target: f.elements['.character-import-code']});
}

for (const split of [false, true]) {
    test(`open, validate, load and import (split roots: ${split})`, async () => {
        const calls = [];
        const f = fixture(async code => { calls.push(code); return {version: 2, characterType: 'PlayerCharacter', name: 'Morgan'}; }, split);
        const button = f.elements['.character-import-submit'];
        assert.match(f.dialog.data.content, /character-import-submit" disabled/);
        assert.equal(button.disabled, true);
        await enter(f, 'abc');
        assert.equal(calls.length, 0);
        assert.equal(button.disabled, true);
        await enter(f, ' abc123 ');
        assert.deepEqual(calls, ['ABC123']);
        assert.equal(f.elements['.character-import-name'].textContent, 'Morgan');
        assert.equal(button.disabled, false);
        await f.listeners.click();
        assert.equal(f.dialog.closed, true);
        assert.equal(f.imports[0].actor, f.actor);
        assert.equal(f.imports[0].data.name, 'Morgan');
    });
}

test('lookup error remains visible and cannot be imported', async () => {
    const f = fixture(async () => { throw new Error('Lookup failed'); });
    await enter(f, 'ABC123');
    assert.equal(f.elements['.character-import-name'].textContent, 'Lookup failed');
    assert.equal(f.elements['.character-import-submit'].disabled, true);
    await f.listeners.click();
    assert.equal(f.imports.length, 0);
});

test('older lookup cannot replace the latest code', async () => {
    const pending = {};
    const f = fixture(code => new Promise(resolve => { pending[code] = resolve; }));
    const first = enter(f, 'ABC123');
    const second = enter(f, 'DEF456');
    pending.DEF456({version: 2, name: 'Latest'});
    await second;
    pending.ABC123({version: 2, name: 'Old'});
    await first;
    assert.equal(f.elements['.character-import-name'].textContent, 'Latest');
    assert.equal(f.dialog.characterData.name, 'Latest');
    await enter(f, '');
    assert.equal(f.elements['.character-import-submit'].disabled, true);
    assert.equal(f.dialog.characterData, undefined);
});

test('Firebase lookup handles success and errors from both requests', async () => {
    const firebaseSource = fs.readFileSync('scripts/firebase.js', 'utf8').replace('export const loadCharacter', 'const loadCharacter');
    async function run(responses) {
        const context = {console: {debug() {}}, setTimeout, clearTimeout, fetch: async () => ({json: async () => responses.shift()})};
        vm.createContext(context);
        vm.runInContext(firebaseSource, context);
        return context._loadCharacter('ABC123');
    }
    const lookup = () => ({fields: {character_uuid: {stringValue: 'id'}}});
    assert.equal((await run([lookup(), {fields: {name: {stringValue: 'Morgan'}}}])).name, 'Morgan');
    await assert.rejects(run([{error: {message: 'Invalid code'}}]), /Invalid code/);
    await assert.rejects(run([lookup(), {error: {message: 'Export unavailable'}}]), /Export unavailable/);
});

test('dialog loads a character through the real Firebase loader', async () => {
    const firebaseSource = fs.readFileSync('scripts/firebase.js', 'utf8').replace('export const loadCharacter', 'const loadCharacter');
    const responses = [
        {fields: {character_uuid: {stringValue: 'id'}}},
        {fields: {name: {stringValue: 'Morgan'}, version: {integerValue: '2'}, characterType: {stringValue: 'PlayerCharacter'}}}
    ];
    const urls = [];
    const context = {console: {debug() {}}, setTimeout: fn => setTimeout(fn, 0), clearTimeout, fetch: async url => { urls.push(url); return {json: async () => responses.shift()}; }};
    vm.createContext(context);
    vm.runInContext(firebaseSource, context);
    const loader = vm.runInContext('loadCharacter', context);
    const f = fixture(loader);
    await enter(f, 'abc123');
    assert.match(urls[0], /code_to_character\/ABC123$/);
    assert.match(urls[1], /character_export\/id$/);
    assert.equal(f.elements['.character-import-name'].textContent, 'Morgan');
    assert.equal(f.elements['.character-import-submit'].disabled, false);
});
