import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as mapPointStyle from '../../src/utils/map-point-style.ts';

const source = readFileSync(new URL('../../src/components/map/point-image-markers.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

const jsx = (type, props, key) => ({ type, props, key });
const mapBrowseState = { openedBangumiDetailsId: null, filteredBangumiId: null };
const platform = { OS: 'ios' };
const localFile = (name) => `file:///cache/Map%20thumbs/${name}`;
let missing = new Set();
let request;
const modules = {
  react: { memo: (component) => component, useMemo: (calculate) => calculate() },
  'react-native': { Platform: platform },
  'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
  '@/hooks/use-map-thumbnails': {
    useMapThumbnails(visible, selectedUrl, paused = false) {
      const urls = Array.from(visible, (item) => item.imageUrl);
      request = { urls, selectedUrl, paused };
      const files = new Map();
      for (const url of selectedUrl ? [...urls, selectedUrl] : urls) {
        assert.match(url, /\.jpg\?plan=h160$/);
        if (!missing.has(url)) files.set(url, localFile(url.split('?')[0]));
      }
      return files;
    },
  },
  '@/lib/constants': {
    FILTER_MODE_MAP_ICON_ZOOM_THRESHOLD_SHOW_IMAGE: 18,
    MAP_ICON_ZOOM_THRESHOLD_SHOW_IMAGE: 18,
    MAP_IMAGE_PRIORITY_BASE_ZOOM_OFFSET: 1,
    SELECTED_MAP_POINT_LAYER_ID: 'selected-map-point',
  },
  '@/services/handlers': { buildImageUrl: (path, variant) => `${path}?${variant}` },
  '@/store/use-map-browse': { useMapBrowse: (select) => select(mapBrowseState) },
  '@/store/use-map-bangumi-filter': { useMapBangumiFilter: (select) => select({ selectedBangumiIds: [] }) },
  '@/utils/map-image-sort': {
    getStableMapImageSortKeys: (_byLatitude, count) => new Uint32Array(count).fill(1),
  },
  '@/utils/map-point-style': mapPointStyle,
  '@rnmapbox/maps': { Images: 'Images', ShapeSource: 'ShapeSource', SymbolLayer: 'SymbolLayer' },
  ahooks: { useDebounce: (value) => value },
};
const module = { exports: {} };
vm.runInNewContext(compiled, { module, exports: module.exports, require: (name) => modules[name] ?? {} });
const PointImageMarkers = module.exports.default;

const bounds = { sw: [138, 34], ne: [140, 36] };
const bangumis = [
  {
    id: 1,
    points: [
      { id: 'low', geo: [35, 139], image: 'low.jpg', priority: 5 },
      { id: 'at-cutoff', geo: [35, 139], image: 'cutoff.jpg', priority: 6 },
      { id: 'outside', geo: [37, 139], image: 'outside.jpg', priority: 8 },
    ],
  },
  { id: 2, points: [{ id: 'other-work', geo: [35, 139], image: 'other.jpg', priority: 8 }] },
];

function renderMarkers(props, { os = 'ios', unavailable = [] } = {}) {
  platform.OS = os;
  missing = new Set(unavailable);
  request = undefined;
  const marker = PointImageMarkers({ bangumis, zoom: 17, bounds, ...props });
  const images = {};
  const registrations = new Map();
  if (!marker) return { images, registrations, source: null };
  assert.equal(marker.type, 'Fragment');
  const [thumbnails, layer] = marker.props.children;
  for (const { type, props, key } of thumbnails) {
    assert.equal(key, props.file);
    assert.ok(!registrations.has(key), `duplicate registration for ${key}`);
    registrations.set(key, type);
    const child = type(props);
    assert.equal(child.type, 'Images');
    const id = mapPointStyle.getPointImageId(props.file);
    assert.deepEqual(Object.keys(child.props.images), [id]);
    assert.ok(!Object.hasOwn(images, id), `duplicate sprite ID ${id}`);
    images[id] = structuredClone(child.props.images[id]);
  }
  return { images, registrations, source: layer ? layer.type(layer.props) : null };
}

function renderedImageIds(props) {
  return Object.keys(renderMarkers(props).images).sort();
}

test('large plans start at zoom 16 and still require a settled viewport', () => {
  const props = {
    zoomThresholdOverride: 16,
    densityZoomThresholdOverride: 17,
    bangumis: [...bangumis, { id: 3, points: [{ id: 'high', geo: [35, 139], image: 'high.jpg', priority: 12 }] }],
  };
  assert.deepEqual(renderedImageIds({ ...props, zoom: 15.9 }), []);
  assert.deepEqual(renderedImageIds({ ...props, zoom: 16, bounds: null }), []);
  assert.deepEqual(renderedImageIds({ ...props, zoom: 16 }), ['point_img_high.jpg']);
});

test('lowering the visibility threshold preserves the original large-plan density curve', () => {
  for (const zoom of [17, 17.5, 18, 19, 20]) {
    assert.deepEqual(
      renderedImageIds({ zoom, zoomThresholdOverride: 16, densityZoomThresholdOverride: 17 }),
      renderedImageIds({ zoom, zoomThresholdOverride: 17 }),
      `image selection should match the original density at zoom ${zoom}`,
    );
  }
  assert.deepEqual(renderedImageIds({ zoom: 17, zoomThresholdOverride: 16, densityZoomThresholdOverride: 17 }), [
    'point_img_cutoff.jpg',
    'point_img_other.jpg',
  ]);
});

test('large plan work filters still limit registered images', () => {
  assert.deepEqual(
    renderedImageIds({
      zoom: 17,
      zoomThresholdOverride: 16,
      densityZoomThresholdOverride: 17,
      selectedBangumiIds: [1],
    }),
    ['point_img_cutoff.jpg'],
  );
});

test('small plans retain images at low zoom without viewport bounds or priority filtering', () => {
  assert.deepEqual(renderedImageIds({ zoom: 4, bounds: null, ignoreZoomThreshold: true }), [
    'point_img_cutoff.jpg',
    'point_img_low.jpg',
    'point_img_other.jpg',
    'point_img_outside.jpg',
  ]);
});

test('home map retains its existing zoom 18 threshold', () => {
  assert.deepEqual(renderedImageIds({ zoom: 17 }), []);
  assert.deepEqual(renderedImageIds({ zoom: 18 }), ['point_img_cutoff.jpg', 'point_img_other.jpg']);
});

test('opening details leaves home images unchanged until the detail filter is activated', () => {
  try {
    mapBrowseState.openedBangumiDetailsId = 1;
    assert.deepEqual(renderedImageIds({ zoom: 18 }), ['point_img_cutoff.jpg', 'point_img_other.jpg']);
    mapBrowseState.filteredBangumiId = 1;
    assert.deepEqual(renderedImageIds({ zoom: 18 }), ['point_img_cutoff.jpg']);
    // Plan maps explicitly opt out of the home detail filter.
    assert.deepEqual(renderedImageIds({ zoom: 18, filteredBangumiId: null, selectedBangumiIds: [2] }), [
      'point_img_other.jpg',
    ]);
  } finally {
    mapBrowseState.openedBangumiDetailsId = null;
    mapBrowseState.filteredBangumiId = null;
  }
});

test('identical point IDs in different works keep separate sprites and select the correct work', () => {
  const point = { ...bangumis[0].points[1], image: 'second.jpg' };
  const work = { id: 2, points: [point] };
  let selection;
  const { images, source } = renderMarkers({
    zoom: 18,
    bangumis: [bangumis[0], work],
    onPointSelect: (...args) => {
      selection = args;
    },
  });
  assert.deepEqual(images, {
    'point_img_cutoff.jpg': { uri: localFile('cutoff.jpg') },
    'point_img_second.jpg': { uri: localFile('second.jpg') },
  });
  const { features } = source.props.shape;
  assert.deepEqual(
    Array.from(features, (feature) => feature.properties.iconImage),
    Object.keys(images),
  );
  const screenPoint = { x: 12, y: 34 };
  source.props.onPress({ features: [features[1]], point: screenPoint });
  assert.deepEqual(selection, [point, work, screenPoint]);
});

test('only the selected sprite is registered before the viewport or density allows ordinary images', () => {
  const selected = { point: bangumis[0].points[0], bangumi: bangumis[0] };
  for (const viewport of [{ zoom: 15.9 }, { zoom: 16, bounds: null }, { zoom: 16 }]) {
    const props = { ...viewport, zoomThresholdOverride: 16, densityZoomThresholdOverride: 17 };
    const { images, source } = renderMarkers({ ...props, selected });
    assert.deepEqual(images, { 'point_img_low.jpg': { uri: localFile('low.jpg') } });
    assert.equal(source, null);
    assert.deepEqual(request, { urls: [], selectedUrl: 'low.jpg?plan=h160', paused: false });
    const noImage = { ...selected, point: { ...selected.point, image: undefined } };
    assert.equal(PointImageMarkers({ bangumis, bounds, ...props, selected: noImage }), null);
  }
});

test('selecting a sparse or out-of-bounds point adds its sprite without changing ordinary features', () => {
  const ordinary = renderMarkers({ zoom: 18 });
  for (const point of [bangumis[0].points[0], bangumis[0].points[2]]) {
    const { images, source } = renderMarkers({ zoom: 18, selected: { point, bangumi: bangumis[0] } });
    assert.deepEqual(images, {
      ...ordinary.images,
      [`point_img_${point.image}`]: { uri: localFile(point.image) },
    });
    assert.deepEqual(source.props.shape, ordinary.source.props.shape);
  }
});

test('selecting visible images reuses their sprites, placement and original source data', () => {
  const ordinary = renderMarkers({ zoom: 18 });
  for (const [bangumi, point] of [
    [bangumis[0], bangumis[0].points[1]],
    [bangumis[1], bangumis[1].points[0]],
  ]) {
    const selected = { bangumi, point };
    const { images, source } = renderMarkers({ zoom: 18, selected });
    assert.equal(request.selectedUrl, `${point.image}?plan=h160`);
    assert.deepEqual(images, ordinary.images);
    assert.deepEqual(source.props.shape, ordinary.source.props.shape);
    const feature = source.props.shape.features.find((item) => item.properties.bangumiId === bangumi.id);
    assert.equal(feature.properties.iconImage, mapPointStyle.getPointImageId(localFile(point.image)));
    assert.deepEqual(Array.from(feature.geometry.coordinates), [point.geo[1], point.geo[0]]);
    const layer = source.props.children;
    assert.equal(layer.type, 'SymbolLayer');
    assert.equal(layer.props.filter, undefined);
    assert.equal(layer.props.belowLayerID, 'selected-map-point');
    assert.deepEqual(structuredClone(layer.props.style), {
      iconImage: ['get', 'iconImage'],
      iconSize: 0.4,
      iconAnchor: 'bottom',
      iconOffset: [0, -16],
      iconAllowOverlap: true,
      iconIgnorePlacement: true,
      symbolSortKey: ['get', 'sortKey'],
    });
  }
});

test('Mapbox receives an absolute Android path or an iOS file URI under the same sprite ID', () => {
  const props = { zoom: 18, selectedBangumiIds: [1] };
  const android = renderMarkers(props, { os: 'android' });
  const ios = renderMarkers(props);
  assert.deepEqual(android.images, { 'point_img_cutoff.jpg': { uri: '/cache/Map thumbs/cutoff.jpg' } });
  assert.deepEqual(ios.images, { 'point_img_cutoff.jpg': { uri: localFile('cutoff.jpg') } });
  assert.deepEqual(android.source.props.shape, ios.source.props.shape);
});

test('pending and failed crops cannot register a remote fallback or expose photo hit targets', () => {
  const selected = { point: bangumis[0].points[1], bangumi: bangumis[0] };
  const props = { zoom: 18, selected };
  const unavailable = ['cutoff.jpg?plan=h160', 'other.jpg?plan=h160'];
  assert.deepEqual(renderMarkers(props, { unavailable }), { images: {}, registrations: new Map(), source: null });
  assert.deepEqual(request, { urls: unavailable, selectedUrl: unavailable[0], paused: false });
  const partial = renderMarkers(props, { unavailable: [unavailable[0]] });
  assert.deepEqual(partial.images, { 'point_img_other.jpg': { uri: localFile('other.jpg') } });
  const features = partial.source.props.shape.features;
  assert.deepEqual(
    Array.from(features, (feature) => feature.properties.id),
    ['other-work'],
  );
  const complete = renderMarkers(props);
  assert.equal(complete.source.props.shape.features.length, 2);
  assert.equal(complete.source.props.shape.features[0].properties.iconImage, 'point_img_cutoff.jpg');
});

test('incremental batches keep existing image keys and remove files that leave the viewport', () => {
  const selected = { point: bangumis[1].points[0], bangumi: bangumis[1] };
  const props = { zoom: 19, selected };
  const unavailable = ['low.jpg?plan=h160', 'cutoff.jpg?plan=h160'];
  const first = renderMarkers(props, { unavailable });
  const second = renderMarkers(props, { unavailable: [unavailable[0]] });
  const complete = renderMarkers(props);
  const other = localFile('other.jpg');
  const cutoff = localFile('cutoff.jpg');
  assert.deepEqual([...first.registrations.keys()], [other]);
  assert.deepEqual(new Set(second.registrations.keys()), new Set([cutoff, other]));
  assert.deepEqual(new Set(complete.registrations.keys()), new Set([localFile('low.jpg'), cutoff, other]));
  assert.equal(second.registrations.get(other), first.registrations.get(other));
  assert.equal(complete.registrations.get(other), first.registrations.get(other));
  assert.equal(complete.registrations.get(cutoff), second.registrations.get(cutoff));

  const moved = renderMarkers({ ...props, bounds: { sw: [138, 36], ne: [140, 38] } });
  assert.deepEqual(new Set(moved.registrations.keys()), new Set([localFile('outside.jpg'), other]));
  assert.equal(moved.registrations.get(other), first.registrations.get(other));
  const zoomedOut = renderMarkers({ ...props, zoom: 17 });
  assert.deepEqual(zoomedOut.registrations, first.registrations);
  assert.equal(zoomedOut.source, null);
});

test('walking preview keeps image registrations while suspending the ordinary layer and its hit targets', () => {
  const selected = { point: bangumis[0].points[2], bangumi: bangumis[0] };
  const props = { zoom: 18, selected };
  const before = renderMarkers(props);
  assert.equal(before.registrations.size, 3);
  assert.equal(before.source.type, 'ShapeSource');
  const preview = renderMarkers({ ...props, paused: true });
  assert.equal(request.paused, true);
  assert.deepEqual(preview.registrations, before.registrations);
  assert.deepEqual(preview.images, before.images);
  assert.equal(preview.source, null);
  const resumed = renderMarkers({ ...props, paused: false });
  assert.equal(request.paused, false);
  assert.deepEqual(resumed.registrations, before.registrations);
  assert.deepEqual(resumed.source.props.shape, before.source.props.shape);
});

test('points sharing a crop keep their own geometry and press identity while registering one sprite', () => {
  const point = { ...bangumis[1].points[0], image: 'cutoff.jpg', geo: [35.1, 139.1] };
  const work = { id: 2, points: [point] };
  let selected;
  const { images, registrations, source } = renderMarkers({
    zoom: 18,
    bangumis: [bangumis[0], work],
    selected: { point, bangumi: work },
    onPointSelect: (p) => {
      selected = p;
    },
  });
  assert.deepEqual(images, { 'point_img_cutoff.jpg': { uri: localFile('cutoff.jpg') } });
  assert.deepEqual([...registrations.keys()], [localFile('cutoff.jpg')]);
  const [first, second] = source.props.shape.features;
  assert.equal(first.properties.iconImage, second.properties.iconImage);
  assert.notDeepEqual(first.geometry.coordinates, second.geometry.coordinates);
  source.props.onPress({ features: [second], point: { x: 12, y: 34 } });
  assert.equal(selected, point);
});

test('replacing a photo at the same point uses a new sprite ID', () => {
  const before = renderMarkers({ zoom: 18, selectedBangumiIds: [1] });
  const point = { ...bangumis[0].points[1], image: 'updated.jpg' };
  const work = { id: 1, points: [point] };
  const after = renderMarkers({ zoom: 18, bangumis: [work], selected: { point, bangumi: work } });
  assert.deepEqual(after.images, { 'point_img_updated.jpg': { uri: localFile('updated.jpg') } });
  const oldSprite = before.source.props.shape.features[0].properties.iconImage;
  assert.notEqual(after.source.props.shape.features[0].properties.iconImage, oldSprite);
});
