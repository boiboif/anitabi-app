import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as uiSizes from '../../src/lib/ui-sizes.ts';
import * as mapPointStyle from '../../src/utils/map-point-style.ts';
import { getSelectedMapPointSource } from '../../src/utils/selected-map-point-source.ts';

const source = readFileSync(new URL('../../src/components/map/map-selected-point-layers.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

const primary = '#FB7299';
const station = (id) => ({
  bangumi: { id: 10, color: '#123456' },
  point: { id: String(id), image: '/' + id + '.jpg', geo: [35, 139 + id / 1000] },
});

const thumbnailUrl = (id) => `https://images.example/${id}.jpg?plan=h160`;
const localUri = (id) => `file:///cache/thumb-${id}.jpg`;

// The thumbnail hook exposes only completed local files, keyed by the full source URL.
// Run the production layer to check Mapbox props and hit areas across cache changes.
function createHarness() {
  const slots = [];
  const frames = new Map();
  const thumbnails = new Map();
  const hits = [];
  let cursor = 0;
  let effects = [];
  let nextFrame = 1;
  let refreshes = 0;
  const frameImage = { refresh: () => refreshes++ };
  const sameDeps = (a, b) => a?.length === b?.length && a.every((value, index) => Object.is(value, b[index]));
  function queueEffect(run, deps) {
    const index = cursor++;
    if (!sameDeps(slots[index]?.deps, deps)) effects.push({ index, run, deps });
  }
  const jsx = (type, props, key) => ({ type, props, key });
  const modules = {
    react: {
      useRef(initial) {
        return slots[cursor++] ??= { current: initial };
      },
      useMemo(calculate, deps) {
        const index = cursor++;
        if (!sameDeps(slots[index]?.deps, deps)) slots[index] = { value: calculate(), deps };
        return slots[index].value;
      },
      useLayoutEffect: queueEffect,
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    '@rnmapbox/maps': {
      Images: 'MapboxImages', Image: 'MapboxImage', ShapeSource: 'ShapeSource',
      SymbolLayer: 'SymbolLayer', CircleLayer: 'CircleLayer',
    },
    '@/hooks/use-map-thumbnails': { useSelectedMapThumbnail: (url) => thumbnails.get(url) },
    tamagui: { View: 'View', useTheme: () => ({ primary: { val: primary } }) },
    '@/lib/constants': { SELECTED_MAP_POINT_LAYER_ID: 'selected-map-point' },
    '@/lib/ui-sizes': uiSizes,
    '@/utils/selected-map-point-source': { getSelectedMapPointSource },
    '@/utils/map-point-style': mapPointStyle,
    '@/services/handlers': { buildImageUrl: (path, variant) => `https://images.example${path}?${variant}` },
  };
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    require: (name) => {
      assert.ok(Object.hasOwn(modules, name), `unexpected import: ${name}`);
      return modules[name];
    },
    requestAnimationFrame(callback) {
      const id = nextFrame++;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame: (id) => frames.delete(id),
  });

  function render(selected, { showImage = true, hidden = false, styleIndex = 0 } = {}) {
    cursor = 0;
    effects = [];
    const tree = module.exports.SelectedPlanMapPointLayer({
      selected, showImage, hidden, styleIndex,
      onHitRectsChange: (key, rects) => hits.push({ key, rects: JSON.parse(JSON.stringify(rects)) }),
    });
    const [images, source] = tree.props.children;
    const texture = images.props.children;
    texture.props.ref.current = frameImage;
    for (const { index, run, deps } of effects) {
      slots[index]?.cleanup?.();
      slots[index] = { deps, cleanup: run() };
    }
    const [dot, center, photo, frame] = source.props.children;
    return {
      images, source, texture, outline: texture.props.children.props,
      feature: source.props.shape.features[0],
      dot: dot.props, center: center.props, photo: photo.props, frame: frame.props,
    };
  }

  return {
    render, thumbnails, hits,
    get refreshes() { return refreshes; },
    flushFrames() {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((callback) => callback());
    },
  };
}

test('selection immediately draws the cached ordinary sprite at the same anchor, with no text label', () => {
  const app = createHarness();
  const selected = station(31);
  app.thumbnails.set(thumbnailUrl(31), localUri(31));
  const { feature, photo, frame, dot, center, source, texture } = app.render(selected);
  assert.equal(feature.properties.iconImage, mapPointStyle.getPointImageId(localUri(31)));
  assert.deepEqual(feature.geometry.coordinates, [...selected.point.geo].reverse());
  for (const [key, value] of Object.entries(mapPointStyle.POINT_IMAGE_STYLE)) {
    assert.deepEqual(photo.style[key], value);
  }
  assert.equal(photo.style.iconOpacity, 1);
  assert.equal(Object.hasOwn(feature.properties, 'framed'), false);
  assert.deepEqual([...photo.filter], ['has', 'iconImage']);
  assert.deepEqual([...frame.filter], ['has', 'iconImage']);
  assert.equal(dot.id, 'selected-map-point', 'ordinary layers are ordered below the selected dot');
  assert.deepEqual(Array.from(source.props.children, (child) => child.type),
    ['CircleLayer', 'CircleLayer', 'SymbolLayer', 'SymbolLayer']);
  assert.equal(center.aboveLayerID, dot.id);
  assert.equal(center.style.circleColor, '#ffffff');
  assert.ok(center.style.circleRadius > 0 && center.style.circleRadius < dot.style.circleRadius);
  assert.equal(photo.aboveLayerID, center.id, 'the selected dot and center must not cover the photo');
  assert.equal(frame.aboveLayerID, photo.id);
  assert.equal(photo.style.textField, undefined);
  assert.equal(frame.style.textField, undefined);
  assert.equal(texture.props.children.props.children, undefined, 'only the outline uses an offscreen view');
  assert.equal(dot.style.circleColor, primary);
  assert.equal(dot.style.circleStrokeColor, '#ffffff');
  assert.equal(dot.style.circleStrokeWidth, 2.25);
  const radius = dot.style.circleRadius + dot.style.circleStrokeWidth;
  assert.equal(2 * radius, uiSizes.SELECTED_MAP_POINT_DOT_DIAMETER);
  assert.deepEqual(app.hits.at(-1).rects[0], { left: -radius, right: radius, top: -radius, bottom: radius });
});

test('ordinary plan dots match the selected stroke without changing diameters or browse strokes', () => {
  const atStop = (expression, zoom) => expression[expression.indexOf(zoom, 3) + 1];
  const plan = mapPointStyle.getMapPointCircleStyle(22);
  for (const [zoom, diameter] of [[12, 11], [18, 22], [22, 22]]) {
    const stroke = atStop(plan.circleStrokeWidth, zoom);
    if (zoom >= 18) assert.equal(stroke, 2.25);
    assert.equal(2 * (atStop(plan.circleRadius, zoom) + stroke), diameter);
  }
  const browse = mapPointStyle.getMapPointCircleStyle();
  assert.deepEqual([12, 18].map((zoom) => atStop(browse.circleStrokeWidth, zoom)), [1.5, 3]);
});

test('all normalized photos keep a 116 × 64 image inside a 122 × 70 frame and hit area', () => {
  const app = createHarness();
  for (const id of [31, 32, 7]) {
    app.thumbnails.set(thumbnailUrl(id), localUri(id));
    const { outline, frame, photo, feature } = app.render(station(id));
    assert.equal(feature.properties.iconImage, mapPointStyle.getPointImageId(localUri(id)));
    assert.equal(frame.style.iconOpacity, 1);
    assert.equal(outline.borderColor, 'primary');
    assert.equal(outline.borderWidth, 3);
    assert.equal(mapPointStyle.POINT_IMAGE_RADIUS, 6);
    assert.equal(outline.rounded, mapPointStyle.POINT_IMAGE_RADIUS + outline.borderWidth);
    assert.equal(mapPointStyle.POINT_IMAGE_WIDTH * photo.style.iconSize, 116);
    assert.equal(mapPointStyle.POINT_IMAGE_HEIGHT * photo.style.iconSize, 64);
    assert.deepEqual([outline.w, outline.h], [122, 70]);
    const bottom = photo.style.iconOffset[1] * photo.style.iconSize + outline.borderWidth;
    assert.deepEqual([...frame.style.iconOffset], [0, bottom]);
    assert.deepEqual(app.hits.at(-1).rects[1], { left: -61, right: 61, top: bottom - 70, bottom });
  }
});

test('only the current local thumbnail enables both the photo and its frame hit area', () => {
  const app = createHarness();
  const [previous, current] = [31, 32].map(station);
  app.render(previous);
  const pending = app.render(current);
  const key = app.hits.at(-1).key;
  assert.equal(Object.hasOwn(pending.feature.properties, 'iconImage'), false);
  assert.equal(app.hits.at(-1).rects.length, 1);

  app.thumbnails.set(thumbnailUrl(31), localUri(31));
  const late = app.render(current);
  assert.equal(Object.hasOwn(late.feature.properties, 'iconImage'), false);
  assert.equal(app.hits.at(-1).key, key);
  assert.equal(app.hits.at(-1).rects.length, 1);

  app.thumbnails.set(thumbnailUrl(32), localUri(32));
  const ready = app.render(current);
  assert.equal(ready.feature.properties.iconImage, mapPointStyle.getPointImageId(localUri(32)));
  assert.deepEqual(ready.feature.geometry, pending.feature.geometry);
  assert.equal(app.hits.at(-1).rects.length, 2);

  app.thumbnails.delete(thumbnailUrl(32));
  const missing = app.render(current);
  assert.equal(Object.hasOwn(missing.feature.properties, 'iconImage'), false);
  assert.equal(missing.dot.style.circleOpacity, 1);
  assert.equal(app.hits.at(-1).rects.length, 1);
  assert.equal(app.render(previous).feature.properties.iconImage, mapPointStyle.getPointImageId(localUri(31)));
});

test('turning photos off, missing images and deselection do not create empty frames', () => {
  const app = createHarness();
  const selected = station(1);
  const noImage = station(2);
  delete noImage.point.image;
  app.thumbnails.set(thumbnailUrl(1), localUri(1));
  app.render(selected);
  for (const [current, showImage] of [[selected, false], [noImage, true]]) {
    const layer = app.render(current, { showImage });
    assert.equal(Object.hasOwn(layer.feature.properties, 'iconImage'), false);
    assert.deepEqual([...layer.photo.filter], ['has', 'iconImage']);
    assert.deepEqual([...layer.frame.filter], ['has', 'iconImage']);
    assert.equal(layer.dot.style.circleOpacity, 1);
    assert.equal(layer.center.style.circleOpacity, 1);
    assert.equal(layer.center.style.circleColor, '#ffffff');
    assert.equal(app.hits.at(-1).rects.length, 1);
  }
  assert.equal(app.render(null).source.props.shape.features.length, 0);
  assert.equal(app.render(selected).feature.properties.iconImage, mapPointStyle.getPointImageId(localUri(1)));
});

test('a style change recreates only the frame registration without a missing image event', () => {
  const app = createHarness();
  const selected = station(31);
  app.thumbnails.set(thumbnailUrl(31), localUri(31));
  let initial = app.render(selected);
  app.flushFrames();
  for (const styleIndex of [1, 0]) {
    const before = app.refreshes;
    const layer = app.render(selected, { styleIndex });
    app.flushFrames();
    assert.equal(layer.source.props.shape, initial.source.props.shape);
    assert.notEqual(layer.images.key, initial.images.key);
    assert.equal(layer.images.key, layer.texture.props.name);
    assert.equal(layer.frame.style.iconImage, layer.texture.props.name);
    layer.images.props.onImageMissing(initial.frame.style.iconImage);
    assert.equal(app.refreshes, before + 1);
    assert.equal(app.render(station(32), { styleIndex }).images.key, layer.images.key);
    app.flushFrames();
    assert.equal(app.refreshes, before + 1);
    initial = app.render(selected, { styleIndex });
  }
});

test('a walking preview hides and restores the cached photo, outline and dot together', () => {
  const app = createHarness();
  const selected = station(31);
  app.thumbnails.set(thumbnailUrl(31), localUri(31));
  const initial = app.render(selected);
  app.flushFrames();
  assert.equal(app.refreshes, 1);
  const before = app.hits.length;
  for (const hidden of [true, false]) {
    const layer = app.render(selected, { hidden });
    assert.equal(layer.source.props.shape, initial.source.props.shape);
    assert.equal(layer.texture.props.ref, initial.texture.props.ref);
    const opacity = hidden ? 0 : 1;
    assert.equal(layer.photo.style.iconOpacity, opacity);
    assert.equal(layer.frame.style.iconOpacity, opacity);
    assert.equal(layer.dot.style.circleOpacity, opacity);
    assert.equal(layer.dot.style.circleStrokeOpacity, opacity);
    assert.equal(layer.center.style.circleOpacity, opacity);
    assert.equal(app.hits.length, hidden ? before : before + 1);
  }
  const refreshes = app.refreshes;
  initial.images.props.onImageMissing(initial.feature.properties.iconImage);
  assert.equal(app.refreshes, refreshes);
  initial.images.props.onImageMissing(initial.frame.style.iconImage);
  assert.equal(app.refreshes, refreshes + 1);
});
