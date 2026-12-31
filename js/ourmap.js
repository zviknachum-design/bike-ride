// "המפה שלנו" for the web page: the same idea as the Android app's ours.xml (a clean off-road map: dirt roads, water,
// woods and names; every small trail and single only when "כל השבילים" is on, singles coloured by mtb:scale),
// drawn from OpenStreetMap data in OpenFreeMap vector tiles. © OpenStreetMap contributors, © OpenMapTiles, OpenFreeMap.
const F = ['Noto Sans Regular'], FB = ['Noto Sans Bold'];
const NAME = ['coalesce', ['get', 'name:he'], ['get', 'name']];
const PATHS = ['all', ['==', ['get', 'class'], 'path']];
const MTB = ['to-number', ['get', 'mtb_scale'], -1];

export function ourStyle(allTrails) {
  const vis = allTrails ? 'visible' : 'none';
  return {
    version: 8,
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: { omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '© OpenStreetMap contributors · © OpenMapTiles · OpenFreeMap' } },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#F8F8F8' } },
      { id: 'landuse', type: 'fill', source: 'omt', 'source-layer': 'landuse', paint: { 'fill-color': ['match', ['get', 'class'],
        ['residential', 'suburb', 'neighbourhood'], '#ECE8E2', ['farmland', 'farm', 'orchard', 'vineyard'], '#F1F0E2', 'transparent'] } },
      { id: 'landcover', type: 'fill', source: 'omt', 'source-layer': 'landcover', paint: { 'fill-color': ['match', ['get', 'class'],
        'wood', '#CFE3C0', 'grass', '#E3EED3', 'farmland', '#F1F0E2', 'sand', '#F3E9C9', 'rock', '#E4E0DA', 'transparent'], 'fill-opacity': 0.9 } },
      { id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park', paint: { 'fill-color': '#D8EBC9', 'fill-opacity': 0.6 } },
      { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': '#A9D3E8' } },
      { id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway', paint: { 'line-color': '#7DB8DA',
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.6, 15, 2], 'line-dasharray': [4, 2] } },
      { id: 'building', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 15, paint: { 'fill-color': '#DDD6CF' } },
      // dirt roads: always there (the clean map keeps them)
      { id: 'track-case', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 11, filter: ['==', ['get', 'class'], 'track'],
        paint: { 'line-color': '#FFFFFF', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1.2, 16, 4.5] } },
      { id: 'track', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 11, filter: ['==', ['get', 'class'], 'track'],
        paint: { 'line-color': '#A0703C', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.8, 16, 2.6] } },
      // every small trail and single: off until "כל השבילים" is on
      { id: 'path', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 12, layout: { visibility: vis },
        filter: ['all', PATHS, ['<', MTB, 0]], paint: { 'line-color': '#6D4C41', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.7, 16, 1.6], 'line-dasharray': [2, 2] } },
      { id: 'single-case', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 12, layout: { visibility: vis, 'line-cap': 'round' },
        filter: ['>=', MTB, 0], paint: { 'line-color': '#FFFFFF', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1.6, 16, 4] } },
      { id: 'single', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 12, layout: { visibility: vis, 'line-cap': 'round' },
        filter: ['>=', MTB, 0], paint: { 'line-color': ['step', MTB, '#2E7D32', 1, '#1565C0', 2, '#C62828', 3, '#212121'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1.1, 16, 2.6] } },
      // roads
      { id: 'road-minor', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 12,
        filter: ['match', ['get', 'class'], ['minor', 'service'], true, false], paint: { 'line-color': '#FFFFFF', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1, 17, 6] } },
      { id: 'road-minor-edge', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 14,
        filter: ['match', ['get', 'class'], ['minor', 'service'], true, false], paint: { 'line-color': '#CFC8C0', 'line-width': 0.6, 'line-gap-width': ['interpolate', ['linear'], ['zoom'], 14, 2, 17, 6] } },
      { id: 'road-mid', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 8,
        filter: ['match', ['get', 'class'], ['secondary', 'tertiary'], true, false], paint: { 'line-color': '#FFF4C2', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.8, 16, 7] } },
      { id: 'road-main', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 6,
        filter: ['match', ['get', 'class'], ['motorway', 'trunk', 'primary'], true, false], paint: { 'line-color': '#F7C98B', 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 1, 16, 9] } },
      { id: 'rail', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 10, filter: ['==', ['get', 'class'], 'rail'],
        paint: { 'line-color': '#999999', 'line-width': 1.2, 'line-dasharray': [3, 3] } },
      // springs, water taps, viewpoints
      { id: 'water-poi', type: 'circle', source: 'omt', 'source-layer': 'poi', minzoom: 13, filter: ['match', ['get', 'class'], ['drinking_water'], true, false],
        paint: { 'circle-color': '#1E88E5', 'circle-radius': 4, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } },
      { id: 'peak', type: 'symbol', source: 'omt', 'source-layer': 'mountain_peak', minzoom: 12,
        layout: { 'text-field': NAME, 'text-font': F, 'text-size': 11, 'text-offset': [0, 0.8] }, paint: { 'text-color': '#6D4C41', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } },
      { id: 'water-name', type: 'symbol', source: 'omt', 'source-layer': 'water_name', minzoom: 11,
        layout: { 'text-field': NAME, 'text-font': F, 'text-size': 11 }, paint: { 'text-color': '#3C78A8', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } },
      { id: 'track-name', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 15,
        filter: ['match', ['get', 'class'], ['track', 'path'], true, false],
        layout: { 'symbol-placement': 'line', 'text-field': NAME, 'text-font': FB, 'text-size': 11 }, paint: { 'text-color': '#606060', 'text-halo-color': '#fff', 'text-halo-width': 2 } },
      { id: 'place', type: 'symbol', source: 'omt', 'source-layer': 'place', filter: ['match', ['get', 'class'], ['city', 'town', 'village', 'hamlet', 'suburb', 'locality'], true, false],
        layout: { 'text-field': NAME, 'text-font': FB, 'text-size': ['match', ['get', 'class'], 'city', 16, 'town', 14, 12] },
        paint: { 'text-color': '#333333', 'text-halo-color': '#fff', 'text-halo-width': 2 } },
    ],
  };
}

/** turns "כל השבילים והסינגלים" on or off on a map that already shows our style */
export function setAllTrails(gl, on) {
  for (const id of ['path', 'single-case', 'single']) try { gl.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none') } catch { }
}
