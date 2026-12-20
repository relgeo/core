import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compileRelGeo, resolveGeometry } from '../resolver';
import { createEvalContext } from '../resolver/eval-context';
import { evaluateExpression } from '../evaluator';
import { defaultTextMetricsProvider } from '../types';
import { serializeResolvedScene } from '../projection';

const example = readFileSync(fileURLToPath(new URL('../../../fixtures/component-target-effects/clamp.yaml', import.meta.url)), 'utf8');

describe('component target effects', () => {
  it('uses effective global parameters for target bindings across profiles and overrides', () => {
    const doc = `version: 0.5
scene: { unit: mm }
parameters:
  selected: { type: objectRef, default: plateA }
profiles:
  alternate: { selected: plateB }
components:
  cutter:
    parameters:
      host: { type: objectRef }
    objects:
      hole: { type: circle, center: [10mm, 10mm], radius: 2mm, meta: { visible: false } }
    effects:
      cut: { operation: subtract, target: host, tools: [hole] }
objects:
  plateA: { type: rect, size: [20mm, 20mm] }
  plateB: { type: rect, size: [20mm, 20mm] }
  cutter1: { type: component, use: cutter, params: { host: selected } }
`;
    const cases = [
      [{}, 'plateA'],
      [{ profile: 'alternate' }, 'plateB'],
      [{ overrides: { selected: 'plateB' } }, 'plateB'],
      [{ profile: 'alternate', overrides: { selected: 'plateA' } }, 'plateA'],
    ] as const;
    const nested = doc
      .replace('objects:\n  plateA:', `  wrapper:
    parameters: { host: { type: objectRef } }
    objects:
      inner: { type: component, use: cutter, params: { host: host } }
objects:
  plateA:`)
      .replace('use: cutter, params: { host: selected }', 'use: wrapper, params: { host: selected }');
    for (const source of [doc, nested]) {
      for (const [options, target] of cases) {
        const scene = compileRelGeo(source, options);
        const other = target === 'plateA' ? 'plateB' : 'plateA';
        expect(scene.objects[target].type).toBe('boolean');
        expect((scene.objects[target] as any).holes).toHaveLength(1);
        expect(scene.objects[other].type).toBe('rect');
      }
    }
    const arraySource = doc
      .replace('selected: { type: objectRef, default: plateA }', 'selected: { type: array, default: [plateA] }')
      .replace('alternate: { selected: plateB }', 'alternate: { selected: [plateA, plateB] }')
      .replace('host: { type: objectRef }', 'host: { type: array }');
    const arrayProfile = compileRelGeo(arraySource, { profile: 'alternate' });
    expect((arrayProfile.objects.plateA as any).holes).toHaveLength(1);
    expect((arrayProfile.objects.plateB as any).holes).toHaveLength(1);
    const arrayOverride = compileRelGeo(arraySource, {
      profile: 'alternate', overrides: { selected: ['plateB'] },
    });
    expect(arrayOverride.objects.plateA.type).toBe('rect');
    expect((arrayOverride.objects.plateB as any).holes).toHaveLength(1);
    expect(() => compileRelGeo(doc, { overrides: { selected: 'missing' } })).toThrow();
  });

  it('cuts the target, preserves source anchors and leaves component presentation intact', () => {
    const scene = compileRelGeo(example);
    expect(scene.objects.plate.type).toBe('boolean');
    expect((scene.objects.plate as any).holes).toHaveLength(1);
    expect(scene.objects['clamp1.body'].type).toBe('rect');
    expect(scene.objects.marker).toMatchObject({ x: 60, y: 35 });
    expect(Object.keys(scene.objects).some(id => id.startsWith('__rg_'))).toBe(false);
    expect(scene.objects.plate.meta).toMatchObject({ fill: '#aaa' });
    const ctx = createEvalContext({ scalars: {}, objects: scene.objects, targetUnit: 'mm', textMetrics: defaultTextMetricsProvider });
    expect(evaluateExpression('area(plate)', ctx)).toBeCloseTo(8400 - Math.PI * 16, 0);
  });
  it('uses the instance placement and transforms for tools', () => {
    const scene = compileRelGeo(example.replace('center: plate.center }\n  marker', 'center: [30mm, 20mm] }\n    transform: [{ rotate: 90deg }]\n  marker'));
    const hole = (scene.objects.plate as any).holes[0].segments;
    expect(hole.length).toBeGreaterThan(0);
    expect(Math.abs(hole[0].x1 - 30)).toBeLessThan(5);
    expect(Math.abs(hole[0].y1 - 20)).toBeLessThan(5);
  });
  it('rejects missing target bindings and invalid targets', () => {
    expect(() => compileRelGeo(example.replace('params: { host: plate }', 'params: {}'))).toThrow();
    expect(() => compileRelGeo(example.replace('params: { host: plate }', 'params: { host: marker }'))).toThrow();
  });
  it('keeps multiple effects independent of declaration order', () => {
    const doc = example.replace('  marker:', `  clamp2:\n    type: component\n    use: clamp\n    params: { host: plate, diameter: 6mm }\n    place: { center: [25mm, 25mm] }\n  marker:`);
    const scene = compileRelGeo(doc);
    expect((scene.objects.plate as any).holes).toHaveLength(2);
  });
  it('applies union before subtraction and handles target arrays independently', () => {
    const doc = example.replace('host: { type: objectRef }', 'host: { type: array, default: [plate, plate2] }')
      .replace('params: { host: plate }', 'params: {}')
      .replace('  marker:', '  plate2: { type: rect, size: [120mm, 70mm] }\n  marker:');
    const scene = compileRelGeo(doc);
    expect(scene.objects.plate.type).toBe('boolean');
    expect(scene.objects.plate2.type).toBe('boolean');
    expect(() => compileRelGeo(doc.replace('[plate, plate2]', '[plate, plate]'))).toThrow();
    const union = example.replace('      cut: { operation: subtract, target: host, tools: [hole] }',
      '      cut: { operation: subtract, target: host, tools: [hole] }\n      add: { operation: union, target: host, tools: [body] }');
    const result = compileRelGeo(union);
    expect((result.objects.plate as any).holes).toHaveLength(1);
  });
  it('recomputes parameter changes and applies union before subtraction regardless of declaration order', () => {
    const area = (text: string) => {
      const scene = compileRelGeo(text);
      const ctx = createEvalContext({ scalars: {}, objects: scene.objects, targetUnit: 'mm', textMetrics: defaultTextMetricsProvider });
      return evaluateExpression('area(plate)', ctx) as number;
    };
    expect(area(example.replace('default: 8mm', 'default: 12mm'))).toBeCloseTo(8400 - Math.PI * 36, 0);
    const cut = '      cut: { operation: subtract, target: host, tools: [hole] }';
    const add = '      add: { operation: union, target: host, tools: [body] }';
    const extended = example.replace('size: [20mm, 20mm]', 'size: [140mm, 20mm]');
    const cutFirst = extended.replace(cut, `${cut}\n${add}`);
    const addFirst = extended.replace(cut, `${add}\n${cut}`);
    expect(area(cutFirst)).toBeCloseTo(8800 - Math.PI * 16, 0);
    expect(area(addFirst)).toBeCloseTo(area(cutFirst), 5);
  });
  it('resolves the shared union and subtraction fixture for each target', () => {
    const doc = readFileSync(fileURLToPath(new URL('../../../fixtures/component-target-effects/union-subtract.yaml', import.meta.url)), 'utf8');
    const scene = compileRelGeo(doc);
    const ctx = createEvalContext({ scalars: {}, objects: scene.objects, targetUnit: 'mm', textMetrics: defaultTextMetricsProvider });
    for (const target of ['plate', 'plate2']) {
      expect(evaluateExpression(`area(${target})`, ctx)).toBeCloseTo(8800 - Math.PI * 16, 0);
    }
  });
  it('retains an empty target identity after complete subtraction', () => {
    const scene = compileRelGeo(example.replace('radius: diameter / 2', 'radius: 100mm'));
    expect(scene.objects.plate).toMatchObject({ type: 'collection', children: [] });
    const ctx = createEvalContext({ scalars: {}, objects: scene.objects, targetUnit: 'mm', textMetrics: defaultTextMetricsProvider });
    expect(evaluateExpression('area(plate)', ctx)).toBe(0);
    expect(scene.objects.marker).toMatchObject({ x: 60, y: 35 });
  });
  it('resolves nested effects on an outer binding and on a local target', () => {
    const load = (name: string) => readFileSync(fileURLToPath(new URL(
      `../../../fixtures/component-target-effects/${name}.yaml`, import.meta.url)), 'utf8');
    const external = compileRelGeo(load('nested'));
    const hole = (external.objects.plate as any).holes[0].segments as { x1: number; y1: number }[];
    expect(hole.reduce((sum, p) => sum + p.x1, 0) / hole.length).toBeCloseTo(20, 1);
    expect(hole.reduce((sum, p) => sum + p.y1, 0) / hole.length).toBeCloseTo(20, 1);
    const local = compileRelGeo(load('local'));
    expect((local.objects['assembly1.plate'] as any).holes).toHaveLength(1);
    expect(Object.keys(local.objects).some(id => id.includes('__rg_'))).toBe(false);
  });
  it('keeps source anchors when union changes the result bounds', () => {
    const doc = example
      .replace('place: { center: plate.center }', 'place: { center: [130mm, 35mm] }')
      .replace('cut: { operation: subtract, target: host, tools: [hole] }',
        'cut: { operation: subtract, target: host, tools: [hole] }\n      add: { operation: union, target: host, tools: [body] }');
    const scene = compileRelGeo(doc);
    const ctx = createEvalContext({ scalars: {}, objects: scene.objects, targetUnit: 'mm', textMetrics: defaultTextMetricsProvider });
    expect(evaluateExpression('plate.center', ctx)).toEqual({ x: 60, y: 35 });
    expect(scene.objects.marker).toMatchObject({ x: 60, y: 35 });
    expect(evaluateExpression('area(plate)', ctx)).toBeGreaterThan(8400);
  });
  it('applies a collection reference to each member', () => {
    const doc = example.replace('host: { type: objectRef }', 'host: { type: collection }')
      .replace('params: { host: plate }', 'params: { host: plates }')
      .replace('  marker:', '  plate2: { type: rect, size: [120mm, 70mm] }\n  plates: { type: collection, children: [plate, plate2] }\n  marker:');
    const scene = compileRelGeo(doc);
    expect((scene.objects.plate as any).holes).toHaveLength(1);
    expect((scene.objects.plate2 as any).holes).toHaveLength(1);
    expect((scene.objects.plates as any).children).toEqual(['plate', 'plate2']);
  });
  it('keeps a wall identity when an opening splits it into islands', () => {
    const doc = readFileSync(fileURLToPath(new URL('../../../fixtures/component-target-effects/door.yaml', import.meta.url)), 'utf8');
    const scene = compileRelGeo(doc);
    const wall = scene.objects.wall as any;
    expect(wall.type).toBe('collection');
    expect(wall.children).toHaveLength(2);
    expect(wall.children.every((id: string) => scene.objects[id]?.type === 'boolean')).toBe(true);
    const ctx = createEvalContext({ scalars: {}, objects: scene.objects, targetUnit: 'mm', textMetrics: defaultTextMetricsProvider });
    expect(evaluateExpression('area(wall)', ctx)).toBeCloseTo((5000 - 900) * 200, 2);
    expect(() => serializeResolvedScene(scene)).not.toThrow();
  });
});
