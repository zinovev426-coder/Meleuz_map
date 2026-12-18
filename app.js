// 1. Создаём карту и базовую подложку OSM
const map = L.map('map').setView([52.96, 55.93], 10);

const osmLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; OpenStreetMap contributors'
}).addTo(map);

// Масштабная линейка слева внизу (под численным масштабом)
L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);

// Умный загрузчик: ищет в data/ и в корне, а также проверяет оба расширения (.tif и .tiff)
async function fetchWithFallback(filePath) {
  const fileName = filePath.replace(/^data\//, '');
  const basePaths = [filePath, fileName];
  const pathsToTry = [];

  for (const p of basePaths) {
    pathsToTry.push(p);
    if (p.endsWith('.tif')) pathsToTry.push(p + 'f');
    if (p.endsWith('.tiff')) pathsToTry.push(p.slice(0, -1));
  }

  for (const path of pathsToTry) {
    try {
      const res = await fetch(path);
      if (res.ok) return res;
    } catch (e) {
      // Пробуем следующий вариант пути
    }
  }
  throw new Error(`Файл ${fileName} не найден`);
}

// 2. СПИСОК ОСНОВНЫХ СЛОЁВ
const MAIN_LAYERS = [
  { name: 'Детальный', file: 'data/detail_small11.tif', type: 'tiff' },
  { name: 'Sentinel-2', file: 'data/meleuzzzz1.tif', type: 'tiff' },
  { name: 'Граница', file: 'data/area.geojson', type: 'geojson' },
  { name: 'Landsat', file: 'data/landsat1.tif', type: 'tiff' },
  {
    name: 'SRTM (30 м)',
    file: 'data/srtm1.tif',
    type: 'tiff',
    legend: {
      title: 'Рельеф SRTM (высота)',
      gradient: 'linear-gradient(90deg, #2b83ba, #abdda4, #ffffbf, #fdae61, #d7191c)',
      min: 'Низины / реки',
      max: 'Возвышенности'
    }
  },
  {
    name: 'NDVI',
    file: 'data/ndvi1.tif',
    type: 'tiff',
    legend: {
      title: 'Индекс растительности NDVI',
      gradient: 'linear-gradient(90deg, #8c510a, #f6e8c3, #a6d96a, #1a9641)',
      min: 'Нет растит.',
      max: 'Густая растит.'
    }
  },
  {
    name: 'Umbra (SAR)',
    file: 'data/urban1.tif',
    type: 'tiff',
    mode: 'pseudocolor',
    legend: {
      title: 'Радар Umbra (SAR)',
      gradient: 'linear-gradient(90deg, #0000ff, #00ffff, #00ff00, #ffff00, #ff0000)',
      min: 'Слабый сигнал',
      max: 'Сильный отраж.'
    }
  }
];

let currentMainLayer = null;
let currentRequestId = 0;
let currentOpacity = 0.9;
const cachedGeoJson = {};

const rasterContainer = document.getElementById('raster-buttons');
const activeFileEl = document.getElementById('active-file');
const opacitySlider = document.getElementById('opacity-slider');
const opacityValueEl = document.getElementById('opacity-value');
const coordsEl = document.getElementById('coords');
const legendEl = document.getElementById('legend');
const legendTitleEl = document.getElementById('legend-title');
const legendBarEl = document.getElementById('legend-bar');
const legendMinEl = document.getElementById('legend-min');
const legendMaxEl = document.getElementById('legend-max');

// Применение прозрачности к любому слою
function applyOpacity(layer, opacity) {
  if (!layer) return;
  if (typeof layer.setOpacity === 'function') {
    layer.setOpacity(opacity);
  } else if (typeof layer.setStyle === 'function') {
    layer.setStyle({ opacity: opacity, fillOpacity: opacity * 0.2 });
  }
}

// Обновление динамической легенды растров
function updateLegend(item) {
  if (item && item.legend) {
    legendTitleEl.textContent = item.legend.title;
    legendBarEl.style.background = item.legend.gradient;
    legendMinEl.textContent = item.legend.min;
    legendMaxEl.textContent = item.legend.max;
    legendEl.style.display = 'block';
  } else {
    legendEl.style.display = 'none';
  }
}

// Загрузка выбранного основного слоя
function loadMainLayer(item, btnElement) {
  const requestId = ++currentRequestId;

  if (item.type === 'geojson') {
    if (cachedGeoJson[item.file]) {
      if (currentMainLayer) map.removeLayer(currentMainLayer);
      currentMainLayer = cachedGeoJson[item.file].addTo(map);
      applyOpacity(currentMainLayer, currentOpacity);
      map.fitBounds(currentMainLayer.getBounds());
      setActiveButton(btnElement, item.name);
      updateLegend(item);
      return;
    }

    activeFileEl.textContent = `Загрузка: ${item.name}...`;
    fetchWithFallback(item.file)
      .then(res => res.json())
      .then(data => {
        if (requestId !== currentRequestId) return;
        if (currentMainLayer) map.removeLayer(currentMainLayer);
        const layer = L.geoJSON(data, {
          style: { color: '#6a1b9a', fillColor: '#7b1fa2', fillOpacity: currentOpacity * 0.2, opacity: currentOpacity, weight: 2.5 }
        }).addTo(map);

        cachedGeoJson[item.file] = layer;
        currentMainLayer = layer;
        map.fitBounds(layer.getBounds());
        setActiveButton(btnElement, item.name);
        updateLegend(item);
      })
      .catch(err => handleError(err, item));
    return;
  }

  // Загрузка GeoTIFF
  activeFileEl.textContent = `Загрузка: ${item.name}...`;
  fetchWithFallback(item.file)
    .then(res => res.arrayBuffer())
    .then(buf => parseGeoraster(buf))
    .then(georaster => {
      if (requestId !== currentRequestId) return;
      if (currentMainLayer) {
        map.removeLayer(currentMainLayer);
        currentMainLayer = null;
      }

      const isSingleBand = georaster.numberOfRasters === 1;
      const isPseudoColor = item.mode === 'pseudocolor' || item.file.includes('urban');
      const isGrayscale = item.mode === 'grayscale' || (isSingleBand && !isPseudoColor);
      const needsPercentile = isPseudoColor || isGrayscale;

      let pMin = georaster.mins[0];
      let pRange = georaster.ranges[0] || 1;

      if (needsPercentile) {
        const sample = [];
        const band0 = georaster.values[0];
        const stepY = Math.max(1, Math.floor(band0.length / 80));
        for (let y = 0; y < band0.length; y += stepY) {
          const row = band0[y];
          const stepX = Math.max(1, Math.floor(row.length / 80));
          for (let x = 0; x < row.length; x += stepX) {
            const v = row[x];
            if (v !== 0 && v !== georaster.noDataValue && !isNaN(v)) sample.push(v);
          }
        }
        sample.sort((a, b) => a - b);
        if (sample.length) {
          pMin = sample[Math.floor(sample.length * 0.02)];
          const pMax = sample[Math.floor(sample.length * 0.98)];
          pRange = (pMax - pMin) || 1;
        }
      }

      const mins = georaster.mins;
      const ranges = georaster.ranges;
      const noData = georaster.noDataValue;

      const layer = new GeoRasterLayer({
        georaster: georaster,
        opacity: currentOpacity,
        resolution: 256,
        pixelValuesToColorFn: values => {
          if (!values || !values.length) return null;
          if (values.length >= 4 && values[3] === 0) return null;
          if (noData !== null && noData !== undefined && !isNaN(noData) && values[0] === noData) return null;
          if (values.every(v => v === 0 || v === noData || isNaN(v))) return null;

          if (isPseudoColor) {
            let t = (values[0] - pMin) / pRange;
            t = Math.max(0, Math.min(1, t));
            t = Math.pow(t, 0.4);
            const r = Math.round(255 * Math.min(1, Math.max(0, 1.5 - Math.abs(4 * t - 3))));
            const g = Math.round(255 * Math.min(1, Math.max(0, 1.5 - Math.abs(4 * t - 2))));
            const b = Math.round(255 * Math.min(1, Math.max(0, 1.5 - Math.abs(4 * t - 1))));
            return `rgb(${r}, ${g}, ${b})`;
          }

          if (isGrayscale) {
            let t = (values[0] - pMin) / pRange;
            t = Math.max(0, Math.min(1, t));
            const gray = Math.round(t * 255);
            return `rgb(${gray}, ${gray}, ${gray})`;
          }

          const scale = (val, i) => {
            if (val === undefined || isNaN(val)) return 0;
            if (mins[i] >= 0 && (mins[i] + (ranges[i] || 0)) <= 255 && ranges[i] > 10) {
              return Math.max(0, Math.min(255, Math.round(val)));
            }
            const range = ranges[i] || 1;
            const norm = (val - mins[i]) / range;
            return Math.max(0, Math.min(255, Math.round(norm * 255)));
          };
          const r = scale(values[0], 0);
          const g = scale(values[1] !== undefined ? values[1] : values[0], 1);
          const b = scale(values[2] !== undefined ? values[2] : values[0], 2);
          return `rgb(${r}, ${g}, ${b})`;
        }
      }).addTo(map);

      currentMainLayer = layer;
      map.fitBounds(layer.getBounds());
      setActiveButton(btnElement, item.name);
      updateLegend(item);
    })
    .catch(err => handleError(err, item));
}

function setActiveButton(btnElement, name) {
  document.querySelectorAll('#raster-buttons .layer-btn').forEach(b => b.classList.remove('active'));
  btnElement.classList.add('active');
  activeFileEl.textContent = `Активный слой: ${name}`;
}

function handleError(err, item) {
  console.error(err);
  activeFileEl.textContent = `Ошибка: ${item.name}`;
  alert(`Не удалось загрузить ${item.file}. Проверь наличие файла.`);
}

// Создаём кнопки для растровых слоёв
MAIN_LAYERS.forEach((item, index) => {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'layer-btn';
  btn.textContent = item.name;
  btn.addEventListener('click', () => loadMainLayer(item, btn));
  rasterContainer.appendChild(btn);

  if (index === 0) {
    loadMainLayer(item, btn);
  }
});

// Ползунок прозрачности
opacitySlider.addEventListener('input', e => {
  const percent = Number(e.target.value);
  currentOpacity = percent / 100;
  opacityValueEl.textContent = `${percent}%`;
  applyOpacity(currentMainLayer, currentOpacity);
});

// Координаты курсора
map.on('mousemove', e => {
  coordsEl.textContent = `Ш: ${e.latlng.lat.toFixed(5)}°, Д: ${e.latlng.lng.toFixed(5)}°`;
});

// Полный экран
const fullscreenBtn = document.getElementById('fullscreen-btn');
fullscreenBtn.addEventListener('click', () => {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen();
  } else {
    document.exitFullscreen();
  }
});

// 3. ВЕКТОРНЫЕ СЛОИ (Точки, Линии, Полигоны с 4 цветами легенды)
const VECTOR_CONFIG = {
  points: { file: 'data/points.geojson', type: 'point' },
  lines: { file: 'data/lines.geojson', type: 'line' },
  polygons: { file: 'data/polygons.geojson', type: 'polygon' }
};

const activeVectorLayers = {};

function onEachFeature(feature, layer) {
  if (feature.properties) {
    const title = feature.properties.name || 'Объект';
    const desc = feature.properties.desc || '';
    layer.bindPopup(`<b>${title}</b><br>${desc}`);
    layer.bindTooltip(title, { sticky: true });
  }
}

document.querySelectorAll('[data-vector]').forEach(btn => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.vector;

    if (activeVectorLayers[key]) {
      map.removeLayer(activeVectorLayers[key]);
      delete activeVectorLayers[key];
      btn.classList.remove('active');
      return;
    }

    const cfg = VECTOR_CONFIG[key];
    fetchWithFallback(cfg.file)
      .then(res => res.json())
      .then(data => {
        const palette = [
          { color: '#b71c1c', fillColor: '#e53935', fillOpacity: 0.55, weight: 2 }, // A — лес
          { color: '#1b5e20', fillColor: '#43a047', fillOpacity: 0.55, weight: 2 }, // B — луг
          { color: '#1a237e', fillColor: '#3949ab', fillOpacity: 0.55, weight: 2 }, // C — водоём
          { color: '#f57f17', fillColor: '#fdd835', fillOpacity: 0.65, weight: 2 }  // D — пашня
        ];
        let polyIdx = 0;

        const layer = L.geoJSON(data, {
          style: () => cfg.type === 'polygon'
            ? palette[polyIdx++ % palette.length]
            : { color: '#1e40af', weight: 3 },
          pointToLayer: (feature, latlng) => L.circleMarker(latlng, {
            radius: 7, fillColor: '#e53935', color: '#222', weight: 1.5, fillOpacity: 0.9
          }),
          onEachFeature: onEachFeature
        }).addTo(map);

        activeVectorLayers[key] = layer;
        btn.classList.add('active');
      })
      .catch(err => {
        console.error(err);
        alert(`Не удалось загрузить ${cfg.file}`);
      });
  });
});

// Кнопка «Очистить»
document.getElementById('clear-vectors').addEventListener('click', () => {
  Object.keys(activeVectorLayers).forEach(key => {
    map.removeLayer(activeVectorLayers[key]);
    delete activeVectorLayers[key];
  });
  document.querySelectorAll('[data-vector]').forEach(btn => btn.classList.remove('active'));
});

// 4. НОВЫЕ СЛОИ (Спутник, Высотная карта, Тепловая карта)
const satelliteLayer = L.tileLayer(
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  { maxZoom: 19, attribution: 'Tiles &copy; Esri' }
);

const topoLayer = L.tileLayer(
  'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
  { maxZoom: 17, attribution: '&copy; OpenTopoMap' }
);

// Точки тепловой карты по Мелеузовскому району
const heatPoints = [
  [52.96, 55.93, 1.0], [52.97, 55.94, 0.9], [52.95, 55.91, 0.95],
  [53.02, 55.98, 0.8], [52.89, 55.85, 0.85], [52.93, 56.05, 0.75],
  [53.05, 55.88, 0.8], [52.98, 55.80, 0.7], [52.965, 55.935, 1.0]
];
const heatLayer = typeof L.heatLayer === 'function'
  ? L.heatLayer(heatPoints, { radius: 35, blur: 20, maxZoom: 13 })
  : null;

const extraLayers = {
  satellite: satelliteLayer,
  topo: topoLayer,
  heat: heatLayer
};

document.querySelectorAll('[data-extra]').forEach(btn => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.extra;
    const layer = extraLayers[key];
    if (!layer) return;

    const isActive = btn.classList.contains('active');

    // Отключаем все остальные дополнительные слои (Спутник / Высотная / Тепловая)
    Object.keys(extraLayers).forEach(k => {
      if (extraLayers[k] && map.hasLayer(extraLayers[k])) {
        map.removeLayer(extraLayers[k]);
      }
      const otherBtn = document.querySelector(`[data-extra="${k}"]`);
      if (otherBtn) otherBtn.classList.remove('active');
    });

    // Если нажали на уже активную кнопку — просто выключаем и возвращаем обычную карту
    if (isActive) return;

    // Если включили тепловую карту — убираем текущий растр, чтобы он её не перекрывал, и центрируем карту
    if (key === 'heat') {
      if (currentMainLayer && map.hasLayer(currentMainLayer)) {
        map.removeLayer(currentMainLayer);
        currentMainLayer = null;
        document.querySelectorAll('#raster-buttons .layer-btn').forEach(b => b.classList.remove('active'));
        activeFileEl.textContent = 'Активный слой: Тепловая карта';
        updateLegend(null);
      }
      map.setView([52.96, 55.93], 10);
    }

    layer.addTo(map);
    btn.classList.add('active');
  });
});
// === ПРАНК: РИКРОЛЛ (УДАЛИТЬ ПЕРЕД СДАЧЕЙ!) ===
(function initRickroll() {
  // Кнопка-ловушка: сейчас стоит полный экран (#fullscreen-btn)
  const targetBtn = document.querySelector('#fullscreen-btn');
  if (!targetBtn) return;

  targetBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopImmediatePropagation(); // Блокирует обычное действие кнопки
    window.location.href = 'https://www.youtube.com/watch?v=QUnw7OjeKBI';
  }, true);
})();
// === КОНЕЦ ПРАНКА ===
// 6. ФИЛЬТРЫ (Яркость +, Контраст) И СЕТКА КООРДИНАТ (Шаг 16)
const mapEl = document.getElementById('map');

document.getElementById('filter-bright').addEventListener('click', e => {
  const isOn = mapEl.classList.toggle('filter-bright');
  e.currentTarget.classList.toggle('active', isOn);
});

document.getElementById('filter-contrast').addEventListener('click', e => {
  const isOn = mapEl.classList.toggle('filter-contrast');
  e.currentTarget.classList.toggle('active', isOn);
});

// Градусная сетка координат с подписями
const graticuleGroup = L.layerGroup();
let gridEnabled = false;

function drawGraticule() {
  graticuleGroup.clearLayers();
  if (!gridEnabled) return;

  const zoom = map.getZoom();
  const step = zoom >= 13 ? 0.02 : zoom >= 11 ? 0.05 : zoom >= 9 ? 0.1 : zoom >= 7 ? 0.5 : zoom >= 5 ? 2 : 10;
  const b = map.getBounds();
  const south = Math.max(-85, Math.floor(b.getSouth() / step) * step);
  const north = Math.min(85, Math.ceil(b.getNorth() / step) * step);
  const west = Math.floor(b.getWest() / step) * step;
  const east = Math.ceil(b.getEast() / step) * step;

  const lineStyle = { color: 'rgba(0, 0, 0, 0.5)', weight: 1, dashArray: '4, 4', interactive: false };
  const labelLat = b.getSouth() + (b.getNorth() - b.getSouth()) * 0.04;
  const labelLng = b.getEast() - (b.getEast() - b.getWest()) * 0.06;

  for (let lng = west; lng <= east + step * 0.01; lng += step) {
    L.polyline([[south, lng], [north, lng]], lineStyle).addTo(graticuleGroup);
    L.marker([labelLat, lng], {
      interactive: false,
      icon: L.divIcon({ className: 'graticule-label', html: `${lng.toFixed(2)}°`, iconSize: null })
    }).addTo(graticuleGroup);
  }

  for (let lat = south; lat <= north + step * 0.01; lat += step) {
    L.polyline([[lat, west], [lat, east]], lineStyle).addTo(graticuleGroup);
    L.marker([lat, labelLng], {
      interactive: false,
      icon: L.divIcon({ className: 'graticule-label', html: `${lat.toFixed(2)}°`, iconSize: null })
    }).addTo(graticuleGroup);
  }
}

document.getElementById('toggle-grid').addEventListener('click', e => {
  gridEnabled = !gridEnabled;
  e.currentTarget.classList.toggle('active', gridEnabled);
  if (gridEnabled) {
    graticuleGroup.addTo(map);
    drawGraticule();
  } else {
    map.removeLayer(graticuleGroup);
  }
});

map.on('moveend zoomend', drawGraticule);
// 7. РАСЧЁТ ПЛОЩАДИ (Шаг 33) И ПАЛИТРА ПОЛИГОНОВ (Шаг 29)
const areaInfoEl = document.getElementById('area-info');
const fillColorEl = document.getElementById('fillColor');
const strokeColorEl = document.getElementById('strokeColor');
const fillOpacityEl = document.getElementById('fillOpacity');
const strokeWidthEl = document.getElementById('strokeWidth');
let paletteEnabled = false;

function ringAreaMeters(coords) {
  const rad = Math.PI / 180;
  const R = 6378137;
  let area = 0;
  if (coords.length > 2) {
    for (let i = 0; i < coords.length; i++) {
      const p1 = coords[i];
      const p2 = coords[(i + 1) % coords.length];
      area += (p2[0] - p1[0]) * rad * (2 + Math.sin(p1[1] * rad) + Math.sin(p2[1] * rad));
    }
    area = (area * R * R) / 2;
  }
  return Math.abs(area);
}

function geometryAreaMeters(geom) {
  if (!geom) return 0;
  if (geom.type === 'Polygon') {
    let total = ringAreaMeters(geom.coordinates[0]);
    for (let i = 1; i < geom.coordinates.length; i++) {
      total -= ringAreaMeters(geom.coordinates[i]);
    }
    return Math.max(0, total);
  }
  if (geom.type === 'MultiPolygon') {
    return geom.coordinates.reduce((sum, poly) => {
      let pArea = ringAreaMeters(poly[0]);
      for (let i = 1; i < poly.length; i++) {
        pArea -= ringAreaMeters(poly[i]);
      }
      return sum + Math.max(0, pArea);
    }, 0);
  }
  return 0;
}

function calcLayerArea(layer) {
  if (!layer || typeof layer.toGeoJSON !== 'function') return 0;
  const gj = layer.toGeoJSON();
  if (gj.type === 'FeatureCollection') {
    return gj.features.reduce((sum, f) => sum + geometryAreaMeters(f.geometry), 0);
  }
  return geometryAreaMeters(gj.geometry || gj);
}

function formatArea(meters) {
  if (!meters || meters <= 0) return '—';
  const ha = meters / 10000;
  const km2 = meters / 1000000;
  return ha >= 1000
    ? `${ha.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} га (${km2.toFixed(1)} км²)`
    : `${ha.toFixed(2)} га`;
}

function attachAreaToPopups(layer) {
  if (!layer || !(layer instanceof L.GeoJSON)) return;
  layer.eachLayer(sub => {
    if (!sub.feature || !sub.feature.geometry) return;
    const area = geometryAreaMeters(sub.feature.geometry);
    if (area <= 0) return;

    const areaLine = `<b>Площадь:</b> ${formatArea(area)}`;
    const popup = sub.getPopup();
    if (popup) {
      const content = String(popup.getContent() || '');
      if (!content.includes('Площадь:')) {
        popup.setContent(`${content}<br>${areaLine}`);
      }
    } else {
      const title = (sub.feature.properties && sub.feature.properties.name) || 'Участок';
      sub.bindPopup(`<b>${title}</b><br>${areaLine}`);
    }
  });
}

function updateAreaDisplay() {
  if (activeVectorLayers.polygons) {
    const area = calcLayerArea(activeVectorLayers.polygons);
    areaInfoEl.textContent = `Площадь полигонов: ${formatArea(area)}`;
  } else if (currentMainLayer && currentMainLayer instanceof L.GeoJSON) {
    const area = calcLayerArea(currentMainLayer);
    areaInfoEl.textContent = `Площадь района: ${formatArea(area)}`;
  } else {
    areaInfoEl.textContent = 'Площадь: —';
  }
}

function getPaletteStyle() {
  return {
    fillColor: fillColorEl.value,
    color: strokeColorEl.value,
    fillOpacity: Number(fillOpacityEl.value) / 100,
    weight: Number(strokeWidthEl.value),
    opacity: 1
  };
}

function repaintPolygons() {
  const style = getPaletteStyle();
  if (activeVectorLayers.polygons) {
    activeVectorLayers.polygons.setStyle(style);
  }
  if (currentMainLayer && currentMainLayer instanceof L.GeoJSON) {
    currentMainLayer.setStyle(style);
  }
}

[fillColorEl, strokeColorEl, fillOpacityEl, strokeWidthEl].forEach(el => {
  el.addEventListener('input', () => {
    paletteEnabled = true;
    repaintPolygons();
  });
});

document.getElementById('resetPalette').addEventListener('click', () => {
  paletteEnabled = false;
  if (activeVectorLayers.polygons) {
    const defaultPalette = [
      { color: '#b71c1c', fillColor: '#e53935', fillOpacity: 0.55, weight: 2 },
      { color: '#1b5e20', fillColor: '#43a047', fillOpacity: 0.55, weight: 2 },
      { color: '#1a237e', fillColor: '#3949ab', fillOpacity: 0.55, weight: 2 },
      { color: '#f57f17', fillColor: '#fdd835', fillOpacity: 0.65, weight: 2 }
    ];
    let idx = 0;
    activeVectorLayers.polygons.eachLayer(sub => {
      if (typeof sub.setStyle === 'function') {
        sub.setStyle(defaultPalette[idx++ % defaultPalette.length]);
      }
    });
  }
  if (currentMainLayer && currentMainLayer instanceof L.GeoJSON) {
    currentMainLayer.setStyle({
      color: '#6a1b9a',
      fillColor: '#7b1fa2',
      fillOpacity: currentOpacity * 0.25,
      opacity: currentOpacity,
      weight: 2.5
    });
  }
});

// Автообновление площади и стилей при добавлении или удалении слоёв
map.on('layeradd layerremove', e => {
  setTimeout(() => {
    if (e.type === 'layeradd' && e.layer instanceof L.GeoJSON) {
      attachAreaToPopups(e.layer);
      if (paletteEnabled) repaintPolygons();
    }
    updateAreaDisplay();
  }, 0);
});
// 8. УСЛОВНЫЕ ЗНАКИ (Шаг 19) И ПОДПИСИ ОБЪЕКТОВ (Шаг 20)
let symbolsEnabled = false;
let labelsEnabled = false;
const starPointsOverlay = L.layerGroup().addTo(map);
const vectorLegendEl = document.getElementById('vector-legend');

function createStarIcon() {
  return L.divIcon({
    className: '',
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    html: `<svg width="24" height="24" viewBox="0 0 24 24">
      <polygon points="12,2 15.1,8.3 22,9.3 17,14.1 18.2,21 12,17.7 5.8,21 7,14.1 2,9.3 8.9,8.3"
               fill="#ffd600" stroke="#222" stroke-width="1.5"/>
    </svg>`
  });
}

function getLabelText(feature, fallback = 'Объект') {
  const props = (feature && feature.properties) || {};
  const title = props.name || fallback;
  const sub = props.landuse || props.class || '';
  return sub ? `${title}<br>${sub}` : title;
}

function applyLabelsToLayer(layer, isPoint = false, fallback = 'Объект') {
  if (!layer || typeof layer.eachLayer !== 'function') return;

  layer.eachLayer(sub => {
    const title = (sub.feature && sub.feature.properties && sub.feature.properties.name) || fallback;
    sub.unbindTooltip();

    // Если точки заменены звёздами, не дублируем подпись на скрытых кружках
    if (layer === activeVectorLayers.points && symbolsEnabled) return;

    if (labelsEnabled) {
      sub.bindTooltip(getLabelText(sub.feature, fallback), {
        permanent: true,
        direction: isPoint ? 'top' : 'center',
        offset: isPoint ? [0, -10] : [0, 0],
        className: 'map-object-label'
      });
    } else {
      sub.bindTooltip(title, { sticky: true });
    }
  });
}

function syncSymbolsAndLabels() {
  // Точки: кружки <-> золотые звёзды
  starPointsOverlay.clearLayers();
  if (activeVectorLayers.points) {
    if (symbolsEnabled) {
      activeVectorLayers.points.setStyle({ opacity: 0, fillOpacity: 0 });
      activeVectorLayers.points.eachLayer(sub => {
        if (typeof sub.getLatLng !== 'function') return;
        const star = L.marker(sub.getLatLng(), { icon: createStarIcon() });
        star.feature = sub.feature;
        const popup = sub.getPopup();
        if (popup) star.bindPopup(popup.getContent());
        star.addTo(starPointsOverlay);
      });
    } else {
      activeVectorLayers.points.setStyle({ opacity: 1, fillOpacity: 0.9 });
    }
  }

  // Линии: синяя сплошная <-> красный пунктир
  if (activeVectorLayers.lines) {
    activeVectorLayers.lines.setStyle(
      symbolsEnabled
        ? { color: '#d50000', weight: 3.5, dashArray: '12, 8' }
        : { color: '#1e40af', weight: 3, dashArray: null }
    );
  }

  // Полигоны и граница района: сплошная <-> точечная граница (цвета сохраняются)
  const polyDash = symbolsEnabled ? { dashArray: '2, 6', lineCap: 'round' } : { dashArray: null };
  if (activeVectorLayers.polygons) activeVectorLayers.polygons.setStyle(polyDash);
  if (currentMainLayer && currentMainLayer instanceof L.GeoJSON) currentMainLayer.setStyle(polyDash);

  // Подписи на всех активных векторных слоях
  if (activeVectorLayers.points) applyLabelsToLayer(activeVectorLayers.points, true);
  if (symbolsEnabled) applyLabelsToLayer(starPointsOverlay, true);
  if (activeVectorLayers.lines) applyLabelsToLayer(activeVectorLayers.lines, false);
  if (activeVectorLayers.polygons) applyLabelsToLayer(activeVectorLayers.polygons, false);
  if (currentMainLayer && currentMainLayer instanceof L.GeoJSON) {
    applyLabelsToLayer(currentMainLayer, false, 'Мелеузовский район');
  }
}

document.getElementById('toggle-symbols').addEventListener('click', e => {
  symbolsEnabled = !symbolsEnabled;
  e.currentTarget.classList.toggle('active', symbolsEnabled);
  if (vectorLegendEl) vectorLegendEl.classList.toggle('symbols-on', symbolsEnabled);
  syncSymbolsAndLabels();
});

document.getElementById('toggle-labels').addEventListener('click', e => {
  labelsEnabled = !labelsEnabled;
  e.currentTarget.classList.toggle('active', labelsEnabled);
  syncSymbolsAndLabels();
});

// Подхватываем новые/удалённые векторные слои автоматически
map.on('layeradd layerremove', e => {
  if (e.layer === starPointsOverlay || !(e.layer instanceof L.GeoJSON)) return;
  setTimeout(syncSymbolsAndLabels, 0);
});
// 9. ОКНО «SAGA GIS»: ВЫБОР СЛОЁВ И ПРОЗРАЧНОСТИ (Шаг 31)
const SAGA_ITEMS = [
  { name: 'Рельеф SRTM (30 м)', file: 'data/srtm1.tif',        type: 'grid',   ramp: 'relief', opacity: 75 },
  { name: 'Индекс NDVI',        file: 'data/ndvi1.tif',        type: 'grid',   ramp: 'ndvi',   opacity: 70 },
  { name: 'Радар Umbra (SAR)',  file: 'data/urban1.tif',       type: 'grid',   ramp: 'sar',    opacity: 70 },
  { name: 'Sentinel-2',         file: 'data/meleuzzzz1.tif',   type: 'rgb',                    opacity: 80 },
  { name: 'Landsat',            file: 'data/landsat1.tif',     type: 'rgb',                    opacity: 80 },
  { name: 'Детальный снимок',   file: 'data/detail_small11.tif', type: 'rgb',                  opacity: 85 },
  { name: 'Граница района',     file: 'data/area.geojson',     type: 'vector', color: '#6a1b9a', opacity: 85 },
  { name: 'Полигоны',           file: 'data/polygons.geojson', type: 'vector', color: '#e53935', opacity: 70 },
  { name: 'Линии',              file: 'data/lines.geojson',    type: 'vector', color: '#1e40af', opacity: 100 },
  { name: 'Точки',              file: 'data/points.geojson',   type: 'vector', color: '#f57f17', opacity: 100 }
];

const SAGA_RAMPS = {
  relief: [[0, [43, 131, 186]], [0.25, [171, 221, 164]], [0.5, [255, 255, 191]], [0.75, [253, 174, 97]], [1, [215, 25, 28]]],
  ndvi:   [[0, [140, 81, 10]],  [0.35, [246, 232, 195]], [0.7, [166, 217, 106]], [1, [26, 150, 65]]],
  sar:    [[0, [0, 0, 255]],    [0.25, [0, 255, 255]],   [0.5, [0, 255, 0]],     [0.75, [255, 255, 0]],  [1, [255, 0, 0]]]
};

function sampleRamp(t, stops) {
  t = Math.max(0, Math.min(1, t));
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (t >= t0 && t <= t1) {
      const k = (t - t0) / (t1 - t0 || 1);
      const r = Math.round(c0[0] + (c1[0] - c0[0]) * k);
      const g = Math.round(c0[1] + (c1[1] - c0[1]) * k);
      const b = Math.round(c0[2] + (c1[2] - c0[2]) * k);
      return `rgb(${r}, ${g}, ${b})`;
    }
  }
  const last = stops[stops.length - 1][1];
  return `rgb(${last[0]}, ${last[1]}, ${last[2]})`;
}

const sagaLayers = {};
const sagaGeorasterCache = {};
const sagaPanel = document.getElementById('saga-panel');

// Рисуем строки со слоями и ползунками
document.getElementById('saga-list').innerHTML = SAGA_ITEMS.map((item, i) => `
  <div class="saga-row">
    <label>
      <input type="checkbox" id="saga-check-${i}">
      ${item.color ? `<i class="swatch-mini" style="background:${item.color}"></i>` : ''}${item.name}
    </label>
    <input type="range" id="saga-op-${i}" min="0" max="100" value="${item.opacity}">
    <span id="saga-val-${i}">${item.opacity}%</span>
  </div>
`).join('');

// Прозрачность меняется сразу, если слой уже на карте
SAGA_ITEMS.forEach((item, i) => {
  const slider = document.getElementById(`saga-op-${i}`);
  slider.addEventListener('input', () => {
    document.getElementById(`saga-val-${i}`).textContent = `${slider.value}%`;
    if (sagaLayers[i]) {
      const op = Number(slider.value) / 100;
      if (item.type === 'vector') {
        sagaLayers[i].setStyle({ opacity: op, fillOpacity: op * 0.4 });
      } else {
        applyOpacity(sagaLayers[i], op);
      }
    }
  });
});

async function createSagaLayer(item, opacity) {
  if (item.type === 'vector') {
    const res = await fetchWithFallback(item.file);
    const data = await res.json();
    return L.geoJSON(data, {
      style: { color: item.color, fillColor: item.color, fillOpacity: opacity * 0.4, opacity: opacity, weight: 2.5 },
      pointToLayer: (f, latlng) => L.circleMarker(latlng, {
        radius: 7, fillColor: item.color, color: '#222', weight: 1.5, opacity: opacity, fillOpacity: opacity
      }),
      onEachFeature: onEachFeature
    });
  }

  let georaster = sagaGeorasterCache[item.file];
  if (!georaster) {
    const res = await fetchWithFallback(item.file);
    const buf = await res.arrayBuffer();
    georaster = await parseGeoraster(buf);
    sagaGeorasterCache[item.file] = georaster;
  }

  const mins = georaster.mins;
  const ranges = georaster.ranges;
  const noData = georaster.noDataValue;

  let pMin = mins[0];
  let pRange = ranges[0] || 1;
  if (item.type === 'grid') {
    const sample = [];
    const band0 = georaster.values[0];
    const stepY = Math.max(1, Math.floor(band0.length / 80));
    for (let y = 0; y < band0.length; y += stepY) {
      const row = band0[y];
      const stepX = Math.max(1, Math.floor(row.length / 80));
      for (let x = 0; x < row.length; x += stepX) {
        const v = row[x];
        if (v !== 0 && v !== noData && !isNaN(v)) sample.push(v);
      }
    }
    sample.sort((a, b) => a - b);
    if (sample.length) {
      pMin = sample[Math.floor(sample.length * 0.02)];
      const pMax = sample[Math.floor(sample.length * 0.98)];
      pRange = (pMax - pMin) || 1;
    }
  }

  return new GeoRasterLayer({
    georaster: georaster,
    opacity: opacity,
    resolution: 256,
    pixelValuesToColorFn: values => {
      if (!values || !values.length) return null;
      if (values.length >= 4 && values[3] === 0) return null;
      if (noData !== null && noData !== undefined && !isNaN(noData) && values[0] === noData) return null;
      if (values.every(v => v === 0 || v === noData || isNaN(v))) return null;

      if (item.type === 'grid') {
        let t = (values[0] - pMin) / pRange;
        t = Math.max(0, Math.min(1, t));
        if (item.ramp === 'sar') t = Math.pow(t, 0.4);
        return sampleRamp(t, SAGA_RAMPS[item.ramp] || SAGA_RAMPS.relief);
      }

      const scale = (val, i) => {
        if (val === undefined || isNaN(val)) return 0;
        if (mins[i] >= 0 && (mins[i] + (ranges[i] || 0)) <= 255 && ranges[i] > 10) {
          return Math.max(0, Math.min(255, Math.round(val)));
        }
        const range = ranges[i] || 1;
        return Math.max(0, Math.min(255, Math.round(((val - mins[i]) / range) * 255)));
      };
      const r = scale(values[0], 0);
      const g = scale(values[1] !== undefined ? values[1] : values[0], 1);
      const b = scale(values[2] !== undefined ? values[2] : values[0], 2);
      return `rgb(${r}, ${g}, ${b})`;
    }
  });
}

async function applySaga() {
  const applyBtn = document.getElementById('saga-apply');
  applyBtn.textContent = 'Загрузка...';
  applyBtn.disabled = true;

  let count = 0;
  let firstBounds = null;

  try {
    for (let i = 0; i < SAGA_ITEMS.length; i++) {
      const item = SAGA_ITEMS[i];
      const checked = document.getElementById(`saga-check-${i}`).checked;
      const op = Number(document.getElementById(`saga-op-${i}`).value) / 100;

      if (!checked) {
        if (sagaLayers[i] && map.hasLayer(sagaLayers[i])) {
          map.removeLayer(sagaLayers[i]);
        }
        continue;
      }

      count++;
      if (!sagaLayers[i]) {
        sagaLayers[i] = await createSagaLayer(item, op);
      }

      if (item.type === 'vector') {
        sagaLayers[i].setStyle({ opacity: op, fillOpacity: op * 0.4 });
      } else {
        applyOpacity(sagaLayers[i], op);
      }

      if (!map.hasLayer(sagaLayers[i])) {
        sagaLayers[i].addTo(map);
      }
      if (!firstBounds && typeof sagaLayers[i].getBounds === 'function') {
        const b = sagaLayers[i].getBounds();
        if (b && b.isValid()) firstBounds = b;
      }
    }

    // Векторы всегда поверх растров
    SAGA_ITEMS.forEach((item, i) => {
      if (item.type === 'vector' && sagaLayers[i] && map.hasLayer(sagaLayers[i]) && typeof sagaLayers[i].bringToFront === 'function') {
        sagaLayers[i].bringToFront();
      }
    });

    if (firstBounds) map.fitBounds(firstBounds);
    activeFileEl.textContent = count > 0 ? `SAGA GIS: слоёв на карте — ${count}` : activeFileEl.textContent;
    sagaPanel.classList.add('hidden');
  } catch (err) {
    console.error(err);
    alert('Ошибка при загрузке слоя в SAGA GIS. Проверь консоль (F12).');
  } finally {
    applyBtn.textContent = 'Добавить на карту';
    applyBtn.disabled = false;
  }
}

document.getElementById('saga-btn').addEventListener('click', () => sagaPanel.classList.toggle('hidden'));
document.getElementById('saga-close').addEventListener('click', () => sagaPanel.classList.add('hidden'));
document.getElementById('saga-apply').addEventListener('click', applySaga);
document.getElementById('saga-clear').addEventListener('click', () => {
  SAGA_ITEMS.forEach((_, i) => { document.getElementById(`saga-check-${i}`).checked = false; });
  applySaga();
});