import assert from 'node:assert/strict';
import test from 'node:test';
import { publicDeclarations } from '../src/modules/capabilities/public-declarations.mjs';
import { sourceTokens } from '../src/modules/capabilities/source-tokenizer.mjs';

for (const type of ['{ can(): boolean }', 'Promise<Array<{ can(): boolean }>>', '() => { can(): boolean }', 'keyof { can(): boolean }']) {
  test(`declaration resolver does not use ${type} as an overload body`, () => {
    assert.deepEqual(publicDeclarations(`export function Policy(): ${type};`).declarations, []);
  });
  test(`declaration resolver locates the runtime body after ${type}`, () => {
    const source = `export function Policy<T extends { id: string }>(): ${type} { return implementation; }`;
    const model = publicDeclarations(source);
    assert.equal(model.declarations.length, 1);
    const declaration = model.declarations[0];
    const body = model.tokens[declaration.bodyStartIndex];
    assert.equal(source.slice(body.start, declaration.declarationRange.end), '{ return implementation; }');
  });
}

for (const source of [
  'declare function Policy(): { can(): boolean }; export { Policy };',
  'declare class Policy { can(): boolean; } export default Policy;',
  'export abstract class Policy { abstract can(): boolean; }',
  'export interface Policy { can(): boolean }',
  'export type Policy = { can(): boolean };',
]) {
  test(`declaration resolver rejects declaration-only evidence: ${source}`, () => {
    assert.deepEqual(publicDeclarations(source).declarations, []);
  });
}

test('JSX tokenizer handles nested Unicode component names and malformed child markup without stalling', () => {
  for (const sample of [
    'export function Page() { return <div><菜单/></div>; }',
    'export function 菜单页面() { return <div><组件.子项 标题="导航" onClick={() => submitOrder()}><按钮 /></组件.子项></div>; }',
    'export function UnsupportedChild() { return <div><!-- note --> a < 1 && b <2 <</div>; }',
    'export function FragmentChild() { return <div><><span>ok</span></></div>; }',
  ]) {
    const tokens = sourceTokens(sample, { jsx: true });
    assert.ok(tokens.length > 0);
    const model = publicDeclarations(sample, { jsx: true });
    assert.equal(model.declarations.length, 1, sample);
    assert.ok(model.closes instanceof Map, sample);
  }
});

test('template interpolation supports arithmetic division and regex literals without consuming subsequent code', () => {
  const sample = [
    'export function RatioView(props: { val: number; a: number; b: number; c: number; d: number; label: string }) {',
    '  const formatted = `${(props.val / 10000).toFixed(2)} and ${(props.a + props.b) / (props.c - props.d)}`;',
    '  const matched = `${/^[a-z]+$/.test(props.label)}`;',
    '  return <div><span>{formatted}</span><span>{matched}</span></div>;',
    '}',
    'export function AfterRatioView() { return <div>ok</div>; }',
  ].join('\n');
  const tokens = sourceTokens(sample, { jsx: true });
  assert.equal(tokens.some((token) => token.kind === 'opaque'), false);
  const model = publicDeclarations(sample, { jsx: true });
  assert.deepEqual(model.declarations.map((entry) => entry.exportedAs), ['RatioView', 'AfterRatioView']);
});
