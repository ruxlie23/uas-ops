/* UAS Ops — live preflight app. All data comes straight from official FAA and NOAA services.
   Records stay on this device (localStorage). No keys or secrets are used. */
(function () {
  'use strict';

  // ---------- constants ----------
  var FAA = 'https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services/';
  var NWS = 'https://api.weather.gov/';
  var SECTIONAL = 'https://tiles.arcgis.com/tiles/ssFJjBXIUyZDrSYZ/arcgis/rest/services/VFR_Sectional/MapServer/tile/{z}/{y}/{x}';
  var KP_URL = 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json';
  var STORE = 'uasops.v1';

  // ---------- small helpers ----------
  function $(sel, root) { return (root || document).querySelector(sel); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtTime(d) { return new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
  function fmtTimeS(d) { return new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }); }
  function fmtDate(d) { return new Date(d).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }); }
  function dur(ms) { var s = Math.max(0, Math.floor(ms / 1000)); var h = Math.floor(s / 3600); var m = Math.floor((s % 3600) / 60); var x = s % 60; return (h ? h + ':' : '') + String(m).padStart(2, '0') + ':' + String(x).padStart(2, '0'); }
  function kmhToKt(v) { return v == null ? null : Math.round(v / 1.852); }
  function mToFt(v) { return v == null ? null : Math.round(v * 3.28084); }
  function mToSm(v) { return v == null ? null : Math.round((v / 1609.344) * 10) / 10; }
  function cToF(v) { return v == null ? null : Math.round(v * 9 / 5 + 32); }
  function toast(msg) { var t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t); setTimeout(function () { t.remove(); }, 2600); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  function getJSON(url, geo) {
    return fetch(url, { headers: geo ? { Accept: 'application/geo+json' } : {} }).then(function (r) {
      if (!r.ok) throw new Error(r.status + ' ' + url.split('?')[0]);
      return r.json();
    });
  }
  function faaQuery(service, params) {
    var p = Object.assign({ where: '1=1', outFields: '*', returnGeometry: 'false', f: 'json', inSR: '4326', outSR: '4326' }, params);
    var qs = Object.keys(p).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(p[k]); }).join('&');
    return getJSON(FAA + service + '/FeatureServer/0/query?' + qs).then(function (j) { if (j.error) throw new Error(service + ': ' + j.error.message); return j; });
  }
  function nm(lat1, lon1, lat2, lon2) { var R = 3440.065, r = Math.PI / 180; var dl = (lat2 - lat1) * r, dn = (lon2 - lon1) * r; var a = Math.sin(dl / 2) * Math.sin(dl / 2) + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dn / 2) * Math.sin(dn / 2); return 2 * R * Math.asin(Math.sqrt(a)); }
  function atPoint(service, lat, lon, extra) {
    return faaQuery(service, Object.assign({ geometry: lon + ',' + lat, geometryType: 'esriGeometryPoint', spatialRel: 'esriSpatialRelIntersects' }, extra || {}));
  }

  // ---------- storage ----------
  var DEFAULT_AIRCRAFT_ITEMS = ['Airframe and arms: no cracks, arms locked', 'Propellers: no nicks or chips, secured', 'Motors: spin freely, no grit or noise', 'Gimbal and camera: cover off, lens clean, moves freely', 'Batteries: charged, cells balanced, no swelling', 'Controller: charged, firmware current, good link', 'Compass and IMU: calibrated, no warnings', 'Remote ID: broadcasting', 'SD card: inserted, enough space', 'Return-to-home altitude set for this site'];
  var DEFAULT_POST_ITEMS = ['Flight start and stop times look right', 'Battery temperature and condition normal, no swelling', 'Airframe, props and gimbal undamaged', 'Motors warm but not hot', 'Media saved and backed up', 'Squawks or repairs noted for next flight'];
  var db = load();
  function load() {
    try { var d = JSON.parse(localStorage.getItem(STORE)); if (d && d.v === 1) return d; } catch (e) { /* ignore */ }
    return { v: 1, aircraft: [{ id: uid(), name: 'My drone', items: DEFAULT_AIRCRAFT_ITEMS.slice() }], postItems: DEFAULT_POST_ITEMS.slice(), sites: [], flights: [], pilot: '' };
  }
  function save() { localStorage.setItem(STORE, JSON.stringify(db)); }

  // ---------- app state ----------
  var S = {
    tab: 'site',
    site: null,            // {lat, lon, name, source}
    air: null,             // airspace briefing
    wx: null,              // weather briefing
    loading: false,
    run: null              // active flight run
  };
  function newRun() {
    return { step: 0, aircraftId: db.aircraft[0] && db.aircraft[0].id, marks: {}, segs: [], runStart: 0, notes: '' };
  }
  S.run = newRun();

  // ---------- map ----------
  var map = L.map('map', { zoomControl: true, worldCopyJump: true }).setView([39.5, -98.35], 4);
  var sectional = L.tileLayer(SECTIONAL, { maxZoom: 16, maxNativeZoom: 12, attribution: 'FAA VFR Sectional' });
  var streets = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' });
  streets.addTo(map);
  var overlays = {
    laanc: L.layerGroup().addTo(map),
    airspace: L.layerGroup().addTo(map),
    sua: L.layerGroup().addTo(map),
    nsufr: L.layerGroup().addTo(map),
    stadiums: L.layerGroup().addTo(map)
  };
  L.control.layers({ 'Streets': streets, 'FAA Sectional chart': sectional }, {
    'LAANC grid (max ft AGL)': overlays.laanc,
    'Controlled airspace (B, C, D, E)': overlays.airspace,
    'Special use and prohibited': overlays.sua,
    'National security no-fly': overlays.nsufr,
    'Stadiums': overlays.stadiums
  }, { collapsed: true }).addTo(map);
  L.control.scale({ imperial: true, metric: false }).addTo(map);
  var siteMarker = null;
  var classColor = { B: '#1D4ED8', C: '#9D174D', D: '#1D4ED8', E: '#9D174D' };

  map.on('click', function (e) { setSite(e.latlng.lat, e.latlng.lng, null, 'map'); });
  var layerTimer = null;
  map.on('moveend', function () { clearTimeout(layerTimer); layerTimer = setTimeout(loadLayers, 350); });

  function bboxParams() {
    var b = map.getBounds();
    return { geometry: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map(function (n) { return n.toFixed(5); }).join(','), geometryType: 'esriGeometryEnvelope', spatialRel: 'esriSpatialRelIntersects', returnGeometry: 'true', f: 'geojson' };
  }
  var layerSeq = 0;
  function loadLayers() {
    var z = map.getZoom(); var seq = ++layerSeq;
    var bp = bboxParams();
    function put(group, promise, style, each) {
      promise.then(function (gj) {
        if (seq !== layerSeq) return;
        group.clearLayers();
        L.geoJSON(gj, { style: style, onEachFeature: each, interactive: false }).addTo(group);
      }).catch(function () { /* layer errors are non-fatal */ });
    }
    if (z >= 12) {
      put(overlays.laanc, faaQuery('FAA_UAS_FacilityMap_Data', Object.assign({}, bp, { outFields: 'CEILING', resultRecordCount: 2000 })),
        function (f) { var c = f.properties.CEILING; return { color: '#1E40AF', weight: 0.6, fillOpacity: c === 0 ? 0.25 : 0.06, fillColor: c === 0 ? '#B91C1C' : '#3B82F6' }; },
        function (f, layer) { if (z >= 13) layer.bindTooltip(String(f.properties.CEILING), { permanent: true, direction: 'center', className: 'laanc-label' }); });
    } else overlays.laanc.clearLayers();
    if (z >= 8) {
      var off = z >= 11 ? 0.0002 : 0.002;
      put(overlays.airspace, faaQuery('Class_Airspace', Object.assign({}, bp, { where: "LOWER_CODE='SFC' AND LOWER_VAL=0 AND CLASS IN ('B','C','D','E')", outFields: 'CLASS,NAME,LOWER_VAL,LOWER_CODE', maxAllowableOffset: off })),
        function (f) { var c = f.properties.CLASS; return { color: classColor[c] || '#64748B', weight: c === 'E' ? 1.5 : 2.5, dashArray: c === 'D' || c === 'E' ? '6 5' : null, fill: false }; });
      put(overlays.sua, faaQuery('Special_Use_Airspace', Object.assign({}, bp, { outFields: 'NAME,TYPE_CODE', maxAllowableOffset: off })),
        function (f) { var t = f.properties.TYPE_CODE; return { color: t === 'P' ? '#B91C1C' : '#7C3AED', weight: 2, fillOpacity: t === 'P' ? 0.15 : 0.04 }; });
      put(overlays.nsufr, faaQuery('DoD_Mar_13', Object.assign({}, bp, { outFields: 'NAME', maxAllowableOffset: off })),
        function () { return { color: '#B91C1C', weight: 2, fillColor: '#B91C1C', fillOpacity: 0.25 }; });
    } else { overlays.airspace.clearLayers(); overlays.sua.clearLayers(); overlays.nsufr.clearLayers(); }
    if (z >= 9) {
      faaQuery('Stadiums', Object.assign({}, bp, { outFields: 'NAME' })).then(function (gj) {
        if (seq !== layerSeq) return; overlays.stadiums.clearLayers();
        (gj.features || []).forEach(function (f) {
          var c = f.geometry && f.geometry.coordinates; if (!c) return;
          L.circle([c[1], c[0]], { radius: 5556, color: '#B45309', weight: 1.5, fillOpacity: 0.05, interactive: false }).addTo(overlays.stadiums);
        });
      }).catch(function () {});
    } else overlays.stadiums.clearLayers();
  }

  // ---------- site selection ----------
  function setSite(lat, lon, name, source) {
    S.site = { lat: +lat, lon: +lon, name: name || (lat.toFixed(5) + ', ' + lon.toFixed(5)), source: source };
    if (siteMarker) siteMarker.setLatLng([lat, lon]); else siteMarker = L.marker([lat, lon]).addTo(map);
    if (map.getZoom() < 13) map.setView([lat, lon], 14); else map.panTo([lat, lon]);
    S.air = null; S.wx = null; S.loading = true;
    S.run = newRun();
    renderAll();
    if (!name) reverseName(lat, lon);
    refreshBriefing();
  }

  function reverseName(lat, lon) {
    getJSON('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&lat=' + lat + '&lon=' + lon).then(function (j) {
      if (S.site && S.site.lat === +lat && j && j.display_name) { S.site.name = j.display_name.split(',').slice(0, 3).join(','); renderAll(); }
    }).catch(function () {});
  }

  function refreshBriefing() {
    var s = S.site; if (!s) return;
    var lat = s.lat, lon = s.lon;
    Promise.all([briefAirspace(lat, lon).catch(function (e) { return { error: e.message }; }), briefWeather(lat, lon).catch(function (e) { return { error: e.message }; })])
      .then(function (r) {
        if (!S.site || S.site.lat !== lat || S.site.lon !== lon) return;
        S.air = r[0]; S.wx = r[1]; S.loading = false; renderAll();
      });
  }

  // ---------- airspace briefing ----------
  function briefAirspace(lat, lon) {
    var q = function (svc, extra) { return atPoint(svc, lat, lon, extra).then(function (j) { return (j.features || []).map(function (f) { return f.attributes; }); }).catch(function () { return null; }); };
    return Promise.all([
      q('FAA_UAS_FacilityMap_Data'),
      q('Class_Airspace', { outFields: 'CLASS,NAME,LOWER_VAL,LOWER_CODE,UPPER_VAL,UPPER_CODE,LOCAL_TYPE,ICAO_ID' }),
      q('Special_Use_Airspace', { outFields: 'NAME,TYPE_CODE,TIMESOFUSE,LOWER_VAL,UPPER_VAL' }),
      q('DoD_Mar_13'),
      q('Part_Time_National_Security_UAS_Flight_Restrictions'),
      q('National_Defense_Airspace_TFR_Areas'),
      q('Stadiums', { distance: 3, units: 'esriSRUnit_NauticalMile', outFields: 'NAME,CITY,STATE' }),
      q('FAA_Recognized_Identification_Areas')
    ]).then(function (r) {
      var grid = r[0], cls = r[1], sua = r[2], nsufr = r[3], ptn = r[4], nda = r[5], stad = r[6], fria = r[7];
      var items = [];
      var failed = r.filter(function (x) { return x === null; }).length;

      // Controlled airspace / LAANC
      // LOWER_CODE 'SFC' with LOWER_VAL > 0 means "starts N ft above the surface" (e.g. Class E5 at 700 ft), so only a 0 floor is surface airspace
      var surface = (cls || []).filter(function (a) { return a.LOWER_CODE === 'SFC' && +a.LOWER_VAL === 0 && ['B', 'C', 'D', 'E'].indexOf(a.CLASS) >= 0; });
      var classes = surface.map(function (a) { return a.CLASS; }).filter(function (v, i, arr) { return arr.indexOf(v) === i; }).sort();
      var cell = grid && grid[0];
      if (cell) {
        var apt = cell.APT1_ICAO || cell.APT1_FAAID || '';
        var laanc = cell.APT1_LAANC === 1;
        if (cell.CEILING === 0) items.push({ key: 'laanc', title: 'LAANC ceiling: 0 ft', detail: 'Class ' + (cell.AIRSPACE_1 || classes.join('/')) + ' near ' + (cell.APT1_NAME || apt) + '. LAANC cannot approve flight here. You need an FAA authorization through DroneZone.', status: 'nogo' });
        else items.push({ key: 'laanc', title: 'Controlled airspace: LAANC up to ' + cell.CEILING + ' ft', detail: 'Class ' + (cell.AIRSPACE_1 || classes.join('/')) + ' near ' + (cell.APT1_NAME || apt) + '. ' + (laanc ? 'LAANC available for this airport.' : 'LAANC not enabled for this airport; request through DroneZone.') + ' Grid effective ' + (cell.MAP_EFF || 'n/a') + '.', status: 'caution', laanc: true });
      } else if (classes.length) {
        items.push({ key: 'laanc', title: 'Controlled airspace: Class ' + classes.join('/'), detail: 'Surface-area ' + surface.map(function (a) { return a.NAME; }).filter(function (v, i, arr) { return arr.indexOf(v) === i; }).join('; ') + '. No LAANC grid cell found here; authorization needed through DroneZone.', status: 'caution' });
      } else if (cls) {
        var over = (cls || []).filter(function (a) { return ['B', 'C', 'D', 'E'].indexOf(a.CLASS) >= 0; }).map(function (a) { return 'Class ' + a.CLASS + ' from ' + a.LOWER_VAL + ' ft ' + (a.LOWER_CODE === 'SFC' ? 'AGL' : a.LOWER_CODE || ''); }).filter(function (v, i, arr) { return arr.indexOf(v) === i; });
        items.push({ key: 'laanc', title: 'Class G (uncontrolled) at the surface', detail: 'No authorization needed up to 400 ft AGL.' + (over.length ? ' Overhead: ' + over.join('; ') + '.' : ''), status: 'go' });
      } else items.push({ key: 'laanc', title: 'Airspace class', detail: 'Could not load FAA airspace data. Check B4UFLY or Autopylot.', status: 'check' });

      // Security / prohibited / TFR shapes
      var hard = [];
      // Washington DC: Flight Restricted Zone (about 15 NM) and Special Flight Rules Area (30 NM) around the DCA VOR/DME
      var dcNm = nm(lat, lon, 38.8597, -77.0363);
      if (dcNm <= 15) hard.push('Washington DC Flight Restricted Zone (' + dcNm.toFixed(1) + ' NM from DCA). Drone flight is prohibited without FAA and TSA approval');
      else if (dcNm <= 30) items.push({ key: 'sfra', title: 'Washington DC Special Flight Rules Area', detail: dcNm.toFixed(1) + ' NM from DCA. Part 107 flights are allowed only with LAANC or FAA authorization where required, and only following the SFRA rules.', status: 'caution' });
      (nsufr || []).forEach(function (a) { hard.push('National security UAS restriction' + (a.NAME ? ': ' + a.NAME : '') + (a.CEILING != null ? ' (to ' + a.CEILING + ' ft)' : '')); });
      (ptn || []).forEach(function (a) { hard.push('Part-time national security restriction' + (a.NAME ? ': ' + a.NAME : '') + '. Check active times.'); });
      (nda || []).forEach(function (a) { hard.push('National Defense Airspace TFR' + (a.NAME ? ': ' + a.NAME : '')); });
      (sua || []).filter(function (a) { return a.TYPE_CODE === 'P'; }).forEach(function (a) { hard.push('Prohibited area ' + a.NAME); });
      items.push(hard.length ? { key: 'security', title: 'No-fly restriction at this spot', detail: hard.join('. ') + '.', status: 'nogo' }
        : { key: 'security', title: 'No national security or prohibited areas', detail: (nsufr && nda) ? 'Checked FAA national security, defense TFR and prohibited area data.' : 'Some restriction data failed to load. Check B4UFLY.', status: (nsufr && nda) ? 'go' : 'check' });

      var otherSua = (sua || []).filter(function (a) { return a.TYPE_CODE !== 'P'; });
      if (otherSua.length) items.push({ key: 'sua', title: 'Special use airspace', detail: otherSua.map(function (a) { return a.NAME + ' (' + ({ R: 'Restricted', W: 'Warning', M: 'MOA', A: 'Alert', D: 'Danger' }[a.TYPE_CODE] || a.TYPE_CODE) + (a.TIMESOFUSE ? ', ' + a.TIMESOFUSE : '') + ')'; }).join('; ') + '.', status: otherSua.some(function (a) { return a.TYPE_CODE === 'R'; }) ? 'nogo' : 'caution' });

      if (stad && stad.length) items.push({ key: 'stadium', title: 'Stadium within 3 NM', detail: stad.map(function (a) { return a.NAME; }).join('; ') + '. Flights are banned within 3 NM up to 3,000 ft during major events (1 hr before to 1 hr after).', status: 'caution' });

      items.push({ key: 'tfr', title: 'Temporary flight restrictions (TFRs)', detail: 'Live TFRs (fires, VIP movement, events) must be checked on the FAA TFR map before every flight. Tap the link and confirm none cover this spot and time.', status: 'check', link: 'https://tfr.faa.gov/tfr3/?page=map' });
      items.push({ key: 'notam', title: 'NOTAMs', detail: 'Check NOTAMs within 5 NM (cranes, towers, events, airport closures).', status: 'check', link: 'https://notams.aim.faa.gov/notamSearch/nsapp.html#/' });
      if (fria && fria.length) items.push({ key: 'fria', title: 'FAA-Recognized Identification Area', detail: (fria[0].NAME || 'FRIA') + '. Drones without Remote ID may fly here.', status: 'go' });

      return { at: Date.now(), items: items, partial: failed > 0, classes: classes, ceiling: cell ? cell.CEILING : (classes.length ? null : 400) };
    });
  }

  // ---------- weather briefing ----------
  function parseValid(v) { var p = v.split('/'); var start = new Date(p[0]).getTime(); var m = /P(?:(\d+)D)?T?(?:(\d+)H)?/.exec(p[1] || ''); var hrs = (m && ((+m[1] || 0) * 24 + (+m[2] || 0))) || 1; return [start, start + hrs * 3600000]; }
  function gridAt(series, t) { if (!series || !series.values) return null; for (var i = 0; i < series.values.length; i++) { var r = parseValid(series.values[i].validTime); if (t >= r[0] && t < r[1]) return series.values[i].value; } return null; }

  function briefWeather(lat, lon) {
    var la = lat.toFixed(4), lo = lon.toFixed(4);
    return getJSON(NWS + 'points/' + la + ',' + lo, true).then(function (pt) {
      var P = pt.properties;
      var obsP = getJSON(P.observationStations + '?limit=3', true).then(function (st) {
        var list = (st.features || []).map(function (f) { return f.properties; });
        function tryObs(i) {
          if (i >= list.length) return null;
          return getJSON(NWS + 'stations/' + list[i].stationIdentifier + '/observations/latest', true).then(function (o) {
            var p = o.properties; if (!p || p.temperature.value == null && p.windSpeed.value == null) return tryObs(i + 1);
            p._station = list[i]; return p;
          }).catch(function () { return tryObs(i + 1); });
        }
        return tryObs(0);
      }).catch(function () { return null; });
      var grid = getJSON(P.forecastGridData, true).catch(function () { return null; });
      var hourly = getJSON(P.forecastHourly, true).catch(function () { return null; });
      var alerts = getJSON(NWS + 'alerts/active?point=' + la + ',' + lo, true).catch(function () { return null; });
      var kp = getJSON(KP_URL).catch(function () { return null; });
      return Promise.all([obsP, grid, hourly, alerts, kp]).then(function (r) {
        return buildWx(P, r[0], r[1], r[2], r[3], r[4]);
      });
    });
  }

  function lowestCeiling(layers) {
    var c = null; (layers || []).forEach(function (l) { if (['BKN', 'OVC', 'VV'].indexOf(l.amount) >= 0 && l.base && l.base.value != null) { var ft = mToFt(l.base.value); if (c == null || ft < c) c = ft; } }); return c;
  }

  function buildWx(P, obs, grid, hourly, alerts, kp) {
    var now = Date.now();
    var w = { at: now, astro: P.astronomicalData || null, tz: P.timeZone, office: P.forecastOffice, items: [] };
    var gp = grid && grid.properties;
    // current conditions: prefer the station observation, fall back to the gridded forecast for this hour
    var cur = {};
    if (obs) {
      var stElev = obs.elevation && obs.elevation.value;
      cur.src = (obs._station.stationIdentifier || '') + ' · ' + (obs._station.name || '') + (obs._station.distance && obs._station.distance.value != null ? ' · ' + (obs._station.distance.value / 1852).toFixed(1) + ' NM away' : '');
      cur.time = obs.timestamp;
      cur.windKt = kmhToKt(obs.windSpeed.value); cur.gustKt = kmhToKt(obs.windGust.value); cur.dir = obs.windDirection.value;
      cur.visSm = mToSm(obs.visibility.value);
      var ceilMsl = lowestCeiling(obs.cloudLayers); cur.ceilFt = ceilMsl; // reported above ground level by ASOS
      cur.clouds = (obs.cloudLayers || []).map(function (l) { return l.amount + (l.base && l.base.value != null ? ' ' + mToFt(l.base.value).toLocaleString() : ''); }).join(', ');
      cur.tempF = cToF(obs.temperature.value); cur.dewF = cToF(obs.dewpoint.value);
      cur.text = obs.textDescription; cur.raw = obs.rawMessage; cur.elevFt = stElev != null ? mToFt(stElev) : null;
    }
    if (gp) {
      if (cur.windKt == null) cur.windKt = kmhToKt(gridAt(gp.windSpeed, now));
      if (cur.gustKt == null) cur.gustKt = kmhToKt(gridAt(gp.windGust, now));
      if (cur.visSm == null) cur.visSm = mToSm(gridAt(gp.visibility, now));
      if (cur.ceilFt == null) cur.ceilFt = mToFt(gridAt(gp.ceilingHeight, now));
      cur.pop = gridAt(gp.probabilityOfPrecipitation, now);
    }
    w.cur = cur;

    // next 12 hours from the gridded forecast
    w.hours = [];
    var hp = hourly && hourly.properties && hourly.properties.periods || [];
    for (var i = 0; i < 12; i++) {
      var t = new Date(); t.setMinutes(0, 0, 0); t = t.getTime() + i * 3600000;
      var hh = hp.filter(function (p) { var s = new Date(p.startTime).getTime(); return s <= t && t < new Date(p.endTime).getTime(); })[0];
      w.hours.push({
        t: t,
        wind: gp ? kmhToKt(gridAt(gp.windSpeed, t)) : null,
        gust: gp ? kmhToKt(gridAt(gp.windGust, t)) : null,
        dir: gp ? gridAt(gp.windDirection, t) : null,
        pop: gp ? gridAt(gp.probabilityOfPrecipitation, t) : null,
        vis: gp ? mToSm(gridAt(gp.visibility, t)) : null,
        ceil: gp ? mToFt(gridAt(gp.ceilingHeight, t)) : null,
        sky: gp ? gridAt(gp.skyCover, t) : null,
        temp: hh ? hh.temperature : null,
        text: hh ? hh.shortForecast : ''
      });
    }

    // Kp
    if (kp && kp.length) {
      var last = kp[kp.length - 1];
      w.kp = { value: +(last.Kp != null ? last.Kp : last[1]), time: last.time_tag || last[0] };
    }
    w.alerts = alerts && alerts.features ? alerts.features.map(function (f) { return { event: f.properties.event, headline: f.properties.headline, severity: f.properties.severity, ends: f.properties.ends || f.properties.expires }; }) : [];

    // evaluate against Part 107 and common sense limits
    var it = w.items;
    if (cur.windKt != null) {
      var g = cur.gustKt || 0;
      var st = (cur.windKt >= 25 || g >= 30) ? 'nogo' : (cur.windKt >= 15 || g >= 20) ? 'caution' : 'go';
      it.push({ key: 'wind', title: 'Wind ' + (cur.dir != null ? Math.round(cur.dir) + '° ' : '') + cur.windKt + ' kt' + (cur.gustKt ? ', gusts ' + cur.gustKt + ' kt' : ''), detail: 'Check against your aircraft\'s wind limit. Winds aloft at 400 ft are often stronger.', status: st });
    } else it.push({ key: 'wind', title: 'Wind', detail: 'No current wind report.', status: 'check' });
    if (cur.visSm != null) it.push({ key: 'vis', title: 'Visibility ' + cur.visSm + ' SM', detail: 'Part 107 needs at least 3 SM from the control station.', status: cur.visSm < 3 ? 'nogo' : 'go' });
    else it.push({ key: 'vis', title: 'Visibility', detail: 'No report.', status: 'check' });
    if (cur.ceilFt != null) it.push({ key: 'ceil', title: 'Cloud ceiling ' + cur.ceilFt.toLocaleString() + ' ft', detail: 'Stay 500 ft below clouds. At this ceiling your max altitude is about ' + Math.max(0, cur.ceilFt - 500).toLocaleString() + ' ft AGL.', status: cur.ceilFt < 600 ? 'nogo' : cur.ceilFt < 900 ? 'caution' : 'go' });
    else it.push({ key: 'ceil', title: 'No cloud ceiling reported', detail: 'Clear or scattered clouds.', status: 'go' });
    if (cur.pop != null) it.push({ key: 'precip', title: 'Precipitation chance ' + cur.pop + '% this hour', detail: cur.text || '', status: cur.pop >= 60 ? 'caution' : 'go' });
    if (w.kp) it.push({ key: 'kp', title: 'Kp index ' + w.kp.value.toFixed(1), detail: w.kp.value >= 5 ? 'Geomagnetic storm. GPS and compass may be unreliable.' : 'Normal GPS reliability.', status: w.kp.value >= 5 ? 'caution' : 'go' });
    if (w.astro) {
      var cb = new Date(w.astro.civilTwilightBegin).getTime(), ce = new Date(w.astro.civilTwilightEnd).getTime();
      var night = now < cb || now > ce;
      it.push({ key: 'daylight', title: night ? 'Night operations right now' : 'Daylight', detail: 'Sunrise ' + fmtTime(w.astro.sunrise) + ', sunset ' + fmtTime(w.astro.sunset) + '. Civil twilight ' + fmtTime(w.astro.civilTwilightBegin) + ' to ' + fmtTime(w.astro.civilTwilightEnd) + '.' + (night ? ' Night flight needs anti-collision lighting visible for 3 SM and the current Part 107 training.' : ''), status: night ? 'caution' : 'go' });
    }
    if (w.alerts.length) it.push({ key: 'alerts', title: 'Weather alerts: ' + w.alerts.length, detail: w.alerts.map(function (a) { return a.event; }).join('; '), status: w.alerts.some(function (a) { return /Severe|Extreme/.test(a.severity); }) ? 'nogo' : 'caution' });
    return w;
  }

  // ---------- overall status ----------
  var RANK = { go: 0, check: 1, caution: 2, nogo: 3 };
  function worst(items) { return (items || []).reduce(function (w, i) { return RANK[i.status] > RANK[w] ? i.status : w; }, 'go'); }
  var LABEL = { go: 'GO', caution: 'CAUTION', nogo: 'NO-GO', check: 'CHECK' };

  // ---------- rendering ----------
  function itemHTML(i, withMarks) {
    var m = withMarks ? S.run.marks['as:' + i.key] : null;
    return '<div class="item"><div class="row"><div><div class="t">' + esc(i.title) + '</div><div class="d">' + esc(i.detail) + '</div></div><span class="pill ' + i.status + '">' + LABEL[i.status] + '</span></div>' +
      (i.link ? '<div class="links"><a href="' + esc(i.link) + '" target="_blank" rel="noopener noreferrer">Open ' + (i.key === 'tfr' ? 'FAA TFR map' : 'FAA NOTAM search') + '</a></div>' : '') +
      (i.laanc ? '<div class="links"><a href="https://www.autopylot.io/" target="_blank" rel="noopener noreferrer">Request LAANC in Autopylot</a><a href="https://faadronezone-access.faa.gov/" target="_blank" rel="noopener noreferrer">FAA DroneZone</a></div>' : '') +
      (withMarks ? '<div class="two"><button class="mark ok" data-mark="as:' + esc(i.key) + '" data-v="ok" aria-pressed="' + (m === 'ok') + '">Reviewed, OK</button><button class="mark bad" data-mark="as:' + esc(i.key) + '" data-v="bad" aria-pressed="' + (m === 'bad') + '">No-go</button></div>' : '') +
      '</div>';
  }

  function renderSite() {
    var el = $('#tab-site');
    if (!S.site) {
      el.innerHTML = '<div class="card"><h2>Check any location</h2><div class="sub">Search an address above, tap "My location", or tap anywhere on the map. You get the live airspace and weather for that spot right away, whether you are there or not.</div></div>' + savedSitesHTML();
      return;
    }
    var s = S.site;
    var head = '<div class="card"><div class="row"><div><h2>' + esc(s.name) + '</h2><div class="sub">' + s.lat.toFixed(5) + ', ' + s.lon.toFixed(5) + (s.source === 'gps' ? ' · from your location' : '') + '</div></div>' +
      '<button class="btn light" id="saveSite" type="button">Save site</button></div></div>';
    if (S.loading) { el.innerHTML = head + '<div class="card"><div class="empty">Pulling live FAA and NOAA data…</div></div>'; return; }
    var all = (S.air && S.air.items || []).concat(S.wx && S.wx.items || []);
    var w = worst(all);
    var msg = { go: 'Clear to plan', caution: 'Fly with caution', nogo: 'Do not fly as planned', check: 'Finish the manual checks' }[w];
    var banner = '<div class="banner ' + w + '"><div style="font-size:12px;font-weight:700;letter-spacing:.4px">SITE STATUS · ' + LABEL[w] + '</div><div class="big">' + msg + '</div><div class="sub" style="color:inherit">Live data pulled ' + fmtTime(S.air && S.air.at || Date.now()) + '. <button class="btn light" id="refresh" type="button" style="min-height:32px;padding:0 10px;font-size:13px;margin-left:6px">Refresh</button></div></div>';
    var airCard = '<div class="card"><h3>Airspace</h3>' + (S.air && S.air.error ? '<div class="sub">Could not load: ' + esc(S.air.error) + '</div>' : (S.air.items.map(function (i) { return itemHTML(i); }).join(''))) + '<div class="stamp">Source: FAA UAS Facility Maps, Class Airspace, Special Use Airspace and National Security UAS Flight Restriction data (FAA ArcGIS).</div></div>';
    var wxCard = '<div class="card"><h3>Weather now</h3>' + (S.wx && S.wx.error ? '<div class="sub">Could not load: ' + esc(S.wx.error) + '</div>' : S.wx.items.map(function (i) { return itemHTML(i); }).join('') + '<div class="stamp">' + esc(S.wx.cur.src || 'NWS gridded forecast') + (S.wx.cur.time ? ' · observed ' + fmtTime(S.wx.cur.time) : '') + '</div>') + '</div>';
    var go = '<button class="btn primary block" id="startFly" type="button">Start airspace checklist</button>';
    el.innerHTML = head + banner + go + airCard + wxCard;
  }

  function savedSitesHTML() {
    if (!db.sites.length) return '';
    return '<div class="card"><h3>Saved sites</h3>' + db.sites.map(function (s) {
      return '<div class="listedit"><span><button class="btn light" style="width:100%;justify-content:flex-start" data-site="' + s.id + '" type="button">' + esc(s.name) + '</button></span><button class="x" aria-label="Remove ' + esc(s.name) + '" data-delsite="' + s.id + '" type="button">✕</button></div>';
    }).join('') + '</div>';
  }

  function renderWeather() {
    var el = $('#tab-weather');
    if (!S.site) { el.innerHTML = '<div class="empty">Pick a location first.</div>'; return; }
    if (S.loading || !S.wx) { el.innerHTML = '<div class="empty">Pulling live weather…</div>'; return; }
    if (S.wx.error) { el.innerHTML = '<div class="card"><div class="sub">Weather could not load: ' + esc(S.wx.error) + '. NWS covers the US only.</div></div>'; return; }
    var c = S.wx.cur;
    var curCard = '<div class="card"><h3>Current conditions</h3><dl class="kv">' +
      '<dt>Wind</dt><dd>' + (c.windKt != null ? (c.dir != null ? Math.round(c.dir) + '° ' : '') + c.windKt + ' kt' + (c.gustKt ? ' G' + c.gustKt : '') : 'n/a') + '</dd>' +
      '<dt>Visibility</dt><dd>' + (c.visSm != null ? c.visSm + ' SM' : 'n/a') + '</dd>' +
      '<dt>Ceiling</dt><dd>' + (c.ceilFt != null ? c.ceilFt.toLocaleString() + ' ft' : 'none') + '</dd>' +
      '<dt>Clouds</dt><dd>' + esc(c.clouds || 'n/a') + '</dd>' +
      '<dt>Temp / dew point</dt><dd>' + (c.tempF != null ? c.tempF + '°F / ' + c.dewF + '°F' : 'n/a') + '</dd>' +
      '<dt>Conditions</dt><dd>' + esc(c.text || '') + '</dd></dl>' +
      (c.raw ? '<div class="raw">' + esc(c.raw) + '</div>' : '') +
      '<div class="stamp">' + esc(c.src || '') + (c.time ? ' · observed ' + fmtTime(c.time) : '') + '</div></div>';
    var rows = S.wx.hours.map(function (h) {
      var wc = h.gust >= 30 || h.wind >= 25 ? 'bad' : h.gust >= 20 || h.wind >= 15 ? 'warn' : '';
      var vc = h.vis != null && h.vis < 3 ? 'bad' : '';
      var cc = h.ceil != null && h.ceil < 600 ? 'bad' : h.ceil != null && h.ceil < 900 ? 'warn' : '';
      return '<tr><td>' + fmtTime(h.t) + '</td><td class="' + wc + '">' + (h.wind != null ? (h.dir != null ? Math.round(h.dir) + '° ' : '') + h.wind : '') + (h.gust ? ' G' + h.gust : '') + '</td><td class="' + vc + '">' + (h.vis != null ? h.vis : '') + '</td><td class="' + cc + '">' + (h.ceil != null ? h.ceil.toLocaleString() : '—') + '</td><td>' + (h.pop != null ? h.pop + '%' : '') + '</td><td>' + (h.temp != null ? h.temp + '°' : '') + '</td><td style="text-align:left">' + esc(h.text) + '</td></tr>';
    }).join('');
    var table = '<div class="card"><h3>Next 12 hours</h3><div class="tablebox"><table class="hours"><thead><tr><th>Time</th><th>Wind kt</th><th>Vis SM</th><th>Ceiling ft</th><th>Precip</th><th>Temp</th><th style="text-align:left">Sky</th></tr></thead><tbody>' + rows + '</tbody></table></div><div class="stamp">NWS gridded forecast (' + esc((S.wx.office || '').split('/').pop()) + '). Amber and red mark values near or past Part 107 limits.</div></div>';
    var a = S.wx.astro;
    var astro = a ? '<div class="card"><h3>Sun and light</h3><dl class="kv"><dt>Civil twilight begins</dt><dd>' + fmtTime(a.civilTwilightBegin) + '</dd><dt>Sunrise</dt><dd>' + fmtTime(a.sunrise) + '</dd><dt>Sunset</dt><dd>' + fmtTime(a.sunset) + '</dd><dt>Civil twilight ends</dt><dd>' + fmtTime(a.civilTwilightEnd) + '</dd></dl></div>' : '';
    var kp = S.wx.kp ? '<div class="card"><h3>Space weather</h3><dl class="kv"><dt>Planetary Kp</dt><dd>' + S.wx.kp.value.toFixed(1) + '</dd></dl><div class="stamp">NOAA Space Weather Prediction Center, ' + esc(S.wx.kp.time) + ' UTC</div></div>' : '';
    var alerts = S.wx.alerts.length ? '<div class="card"><h3>Active alerts</h3>' + S.wx.alerts.map(function (x) { return '<div class="item"><div class="t">' + esc(x.event) + '</div><div class="d">' + esc(x.headline || '') + '</div></div>'; }).join('') + '</div>' : '';
    var links = '<div class="card"><h3>More aviation weather</h3><div class="links"><a href="https://aviationweather.gov/data/taf/?ids=' + esc(((c.src || '').split(' ')[0]) || '') + '" target="_blank" rel="noopener noreferrer">TAF for nearest airport</a><a href="https://aviationweather.gov/gfa/" target="_blank" rel="noopener noreferrer">Graphical forecasts</a><a href="https://aviationweather.gov/windtemp/" target="_blank" rel="noopener noreferrer">Winds aloft</a></div></div>';
    el.innerHTML = alerts + curCard + table + astro + kp + links;
  }

  // ----- fly flow -----
  var STEPS = ['Airspace', 'Aircraft', 'Fly', 'Postflight', 'Save'];
  function aircraft() { return db.aircraft.filter(function (a) { return a.id === S.run.aircraftId; })[0] || db.aircraft[0]; }
  function stepItems(step) {
    if (step === 0) return (S.air && S.air.items || []).concat(S.wx && S.wx.items || []);
    if (step === 1) return (aircraft() ? aircraft().items : []).map(function (t, i) { return { key: 'ac' + i, title: t }; });
    if (step === 3) return db.postItems.map(function (t, i) { return { key: 'pf' + i, title: t }; });
    return [];
  }
  function stepState(step) {
    var items = stepItems(step); var marked = 0, bad = 0;
    items.forEach(function (i) { var m = S.run.marks[(step === 0 ? 'as:' : '') + i.key]; if (m) marked++; if (m === 'bad') bad++; });
    return { total: items.length, marked: marked, bad: bad, complete: items.length > 0 && marked === items.length };
  }

  function renderFly() {
    var el = $('#tab-fly'); var r = S.run;
    if (!S.site) { el.innerHTML = '<div class="empty">Pick a location on the Site tab first.</div>'; return; }
    if (S.loading) { el.innerHTML = '<div class="empty">Waiting for live data…</div>'; return; }
    var steps = '<div class="steps">' + STEPS.map(function (n, i) { return '<div class="' + (i < r.step ? 'done' : i === r.step ? 'now' : '') + '">' + n + '</div>'; }).join('') + '</div>';
    var body = '', next = '', ok = false;
    if (r.step === 0 || r.step === 1 || r.step === 3) {
      var st = stepState(r.step);
      var title = ['Airspace checklist', 'Aircraft checklist', '', 'Postflight checklist'][r.step];
      var bn = st.bad ? ['nogo', r.step === 0 ? 'No-go marked. Flight blocked.' : r.step === 1 ? 'Failed item. Aircraft grounded.' : 'Issue logged. Note it below.'] : st.complete ? ['go', 'All items checked'] : ['check', 'Mark every item to continue'];
      var pick = '';
      if (r.step === 1) pick = '<label class="field">Aircraft<select id="acPick">' + db.aircraft.map(function (a) { return '<option value="' + a.id + '"' + (a.id === r.aircraftId ? ' selected' : '') + '>' + esc(a.name) + '</option>'; }).join('') + '</select></label>';
      var list = stepItems(r.step).map(function (i) {
        var k = (r.step === 0 ? 'as:' : '') + i.key; var m = r.marks[k];
        if (r.step === 0) return itemHTML(i, true);
        return '<div class="item"><div class="row"><div class="t">' + esc(i.title) + '</div><span class="pill ' + (m === 'ok' ? 'go' : m === 'bad' ? 'nogo' : 'check') + '">' + (m === 'ok' ? 'PASS' : m === 'bad' ? 'FAIL' : 'TO DO') + '</span></div><div class="two"><button class="mark ok" data-mark="' + k + '" data-v="ok" aria-pressed="' + (m === 'ok') + '">Pass</button><button class="mark bad" data-mark="' + k + '" data-v="bad" aria-pressed="' + (m === 'bad') + '">Fail</button></div></div>';
      }).join('');
      body = '<div class="card"><h2>' + title + '</h2>' + pick + '<div class="banner ' + bn[0] + '" style="flex-direction:row;justify-content:space-between;font-weight:600;font-size:14px"><span>' + bn[1] + '</span><span>' + st.marked + ' of ' + st.total + '</span></div>' + list +
        (r.step === 3 ? '<label class="field">Notes and squawks<textarea id="runNotes" rows="3">' + esc(r.notes) + '</textarea></label>' : '') + '</div>';
      ok = st.complete && (r.step === 3 || !st.bad);
      next = ['Continue to aircraft checklist', 'Ready to fly', '', 'Continue to save'][r.step];
    } else if (r.step === 2) {
      var running = !!r.runStart;
      var total = r.segs.reduce(function (a, g) { return a + g.stop - g.start; }, 0) + (running ? Date.now() - r.runStart : 0);
      body = '<div class="timer"><div class="sub">Total flight time</div><div class="clock" id="clock">' + dur(total) + '</div><div class="sub">' + (running ? 'Started ' + fmtTimeS(r.runStart) : r.segs.length ? r.segs.length + ' flight(s) logged' : 'Ready') + '</div><button class="btn ' + (running ? 'stop' : 'go') + '" id="timerBtn" type="button" style="min-width:200px;min-height:56px;border-radius:999px;font-size:18px">' + (running ? 'Stop' : r.segs.length ? 'Start again' : 'Start') + '</button></div>' +
        '<div class="card"><h3>Time log</h3>' + (r.segs.length ? r.segs.map(function (g, i) { return '<div class="row" style="font-size:14px"><strong>Flight ' + (i + 1) + '</strong><span>' + fmtTimeS(g.start) + ' to ' + fmtTimeS(g.stop) + '</span><strong>' + dur(g.stop - g.start) + '</strong></div>'; }).join('') : '<div class="sub">Each Start and Stop records the exact time.</div>') + '</div>' +
        '<div class="card"><h3>Briefing</h3><div class="sub">' + esc(S.site.name) + '</div><div class="d">' + esc(((S.air && S.air.items && S.air.items[0]) || {}).title || '') + '</div><div class="d">' + esc(((S.wx && S.wx.items && S.wx.items[0]) || {}).title || '') + '</div></div>';
      ok = !running && r.segs.length > 0;
      next = 'Continue to postflight';
    } else if (r.step === 4) {
      var t = r.segs.reduce(function (a, g) { return a + g.stop - g.start; }, 0);
      body = '<div class="card"><h2>Review and save</h2><dl class="kv"><dt>Site</dt><dd>' + esc(S.site.name) + '</dd><dt>Aircraft</dt><dd>' + esc(aircraft() ? aircraft().name : '') + '</dd><dt>Flights</dt><dd>' + r.segs.length + '</dd><dt>Total time</dt><dd>' + dur(t) + '</dd><dt>First takeoff</dt><dd>' + (r.segs[0] ? fmtTimeS(r.segs[0].start) : '') + '</dd><dt>Last landing</dt><dd>' + (r.segs.length ? fmtTimeS(r.segs[r.segs.length - 1].stop) : '') + '</dd></dl>' +
        '<label class="field">Remote pilot in command<input id="pilotName" value="' + esc(db.pilot) + '" placeholder="Your name" autocomplete="name"></label></div>';
      ok = true; next = 'Sign and save flight';
    }
    el.innerHTML = steps + body + '<div class="two" style="grid-template-columns:auto 1fr">' + (r.step > 0 ? '<button class="btn light" id="flyBack" type="button"' + (r.runStart ? ' disabled' : '') + '>Back</button>' : '<span></span>') + '<button class="btn primary block" id="flyNext" type="button"' + (ok ? '' : ' disabled') + '>' + next + '</button></div>';
  }

  function saveFlight() {
    var r = S.run;
    db.pilot = ($('#pilotName') && $('#pilotName').value.trim()) || db.pilot;
    var rec = {
      id: uid(), savedAt: Date.now(), pilot: db.pilot, site: S.site, aircraft: aircraft() ? aircraft().name : '',
      segs: r.segs, totalMs: r.segs.reduce(function (a, g) { return a + g.stop - g.start; }, 0),
      airspace: stepItems(0).map(function (i) { return { title: i.title, status: i.status, mark: r.marks['as:' + i.key] }; }),
      aircraftChecks: stepItems(1).map(function (i) { return { title: i.title, mark: r.marks[i.key] }; }),
      postChecks: stepItems(3).map(function (i) { return { title: i.title, mark: r.marks[i.key] }; }),
      notes: r.notes, airAt: S.air && S.air.at, wxAt: S.wx && S.wx.at
    };
    db.flights.unshift(rec); save();
    S.run = newRun(); toast('Flight saved to your log'); setTab('log');
  }

  function renderLog() {
    var el = $('#tab-log');
    if (!db.flights.length) { el.innerHTML = '<div class="empty">No flights saved yet.</div>'; return; }
    el.innerHTML = '<div class="row"><h2 style="margin:0;font-size:18px">Flight log</h2><button class="btn light" id="exportCsv" type="button">Export CSV</button></div>' + db.flights.map(function (f) {
      var bad = f.aircraftChecks.concat(f.postChecks).filter(function (c) { return c.mark === 'bad'; }).length;
      return '<div class="card"><div class="row"><div><h3>' + esc(f.site.name) + '</h3><div class="sub">' + fmtDate(f.savedAt) + ' · ' + esc(f.aircraft) + ' · ' + esc(f.pilot || '') + '</div></div><span class="pill ' + (bad ? 'caution' : 'go') + '">' + dur(f.totalMs) + '</span></div>' +
        f.segs.map(function (g, i) { return '<div class="d">Flight ' + (i + 1) + ': ' + fmtTimeS(g.start) + ' to ' + fmtTimeS(g.stop) + ' (' + dur(g.stop - g.start) + ')</div>'; }).join('') +
        (f.notes ? '<div class="d"><strong>Notes:</strong> ' + esc(f.notes) + '</div>' : '') + '</div>';
    }).join('');
  }

  function exportCsv() {
    var rows = [['Date', 'Pilot', 'Site', 'Latitude', 'Longitude', 'Aircraft', 'Flight #', 'Start', 'Stop', 'Duration', 'Notes']];
    db.flights.forEach(function (f) { f.segs.forEach(function (g, i) { rows.push([fmtDate(f.savedAt), f.pilot, f.site.name, f.site.lat, f.site.lon, f.aircraft, i + 1, new Date(g.start).toISOString(), new Date(g.stop).toISOString(), dur(g.stop - g.start), f.notes]); }); });
    var csv = rows.map(function (r) { return r.map(function (c) { c = String(c == null ? '' : c); if (/^[=+\-@]/.test(c)) c = "'" + c; return '"' + c.replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'uas-ops-flight-log.csv'; a.click();
  }

  function renderSetup() {
    var el = $('#tab-setup');
    var ac = db.aircraft.map(function (a) {
      return '<div class="card"><div class="row"><h3>' + esc(a.name) + '</h3>' + (db.aircraft.length > 1 ? '<button class="x" data-delac="' + a.id + '" aria-label="Remove aircraft ' + esc(a.name) + '" type="button">✕</button>' : '') + '</div>' +
        a.items.map(function (t, i) { return '<div class="listedit"><span>' + esc(t) + '</span><button class="x" data-delitem="' + a.id + ':' + i + '" aria-label="Remove item" type="button">✕</button></div>'; }).join('') +
        '<form class="listedit" data-additem="' + a.id + '"><input aria-label="New checklist item" placeholder="Add a checklist item" style="flex:1;min-height:44px;border:1px solid #94A3B8;border-radius:10px;padding:0 12px"><button class="btn light" type="submit">Add</button></form></div>';
    }).join('');
    var post = '<div class="card"><h3>Postflight checklist</h3>' + db.postItems.map(function (t, i) { return '<div class="listedit"><span>' + esc(t) + '</span><button class="x" data-delpost="' + i + '" aria-label="Remove item" type="button">✕</button></div>'; }).join('') +
      '<form class="listedit" data-addpost="1"><input aria-label="New postflight item" placeholder="Add a postflight item" style="flex:1;min-height:44px;border:1px solid #94A3B8;border-radius:10px;padding:0 12px"><button class="btn light" type="submit">Add</button></form></div>';
    el.innerHTML = '<div class="card"><h2>Aircraft and checklists</h2><div class="sub">Each aircraft has its own preflight checklist. Everything here is stored only on this device.</div><form class="listedit" id="addAc"><input aria-label="New aircraft name" placeholder="Add an aircraft (e.g. Mavic 3E)" style="flex:1;min-height:44px;border:1px solid #94A3B8;border-radius:10px;padding:0 12px"><button class="btn primary" type="submit">Add</button></form></div>' + ac + post +
      '<div class="card"><h3>Data sources</h3><div class="sub">Airspace: FAA UAS Facility Maps, Class Airspace, Special Use Airspace, National Security UAS Flight Restrictions, Stadiums. Weather: National Weather Service. Space weather: NOAA SWPC. Charts: FAA VFR Sectional. Search: OpenStreetMap Nominatim. This app is a planning aid; official FAA sources remain the authority.</div></div>';
  }

  function renderAll() { renderSite(); renderWeather(); renderFly(); renderLog(); renderSetup(); }

  function setTab(t) {
    S.tab = t;
    document.querySelectorAll('.tabs button').forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === t)); });
    document.querySelectorAll('.tabpane').forEach(function (p) { p.hidden = p.id !== 'tab-' + t; });
    renderAll();
  }

  // ---------- events ----------
  document.querySelector('.tabs').addEventListener('click', function (e) { var b = e.target.closest('button[data-tab]'); if (b) setTab(b.dataset.tab); });

  $('#searchForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var q = $('#q').value.trim(); if (!q) return;
    var ll = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(q);
    if (ll) { setSite(+ll[1], +ll[2], null, 'coords'); return; }
    var box = $('#results'); box.hidden = false; box.innerHTML = '<button type="button" disabled>Searching…</button>';
    getJSON('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&countrycodes=us&q=' + encodeURIComponent(q)).then(function (res) {
      if (!res.length) { box.innerHTML = '<button type="button" disabled>No matches. Try a full address or lat, lon.</button>'; return; }
      box.innerHTML = res.map(function (r, i) { return '<button type="button" data-r="' + i + '">' + esc(r.display_name) + '</button>'; }).join('');
      box.onclick = function (ev) { var b = ev.target.closest('button[data-r]'); if (!b) return; var r = res[+b.dataset.r]; box.hidden = true; setSite(+r.lat, +r.lon, r.display_name.split(',').slice(0, 3).join(','), 'search'); setTab('site'); };
    }).catch(function () { box.innerHTML = '<button type="button" disabled>Search failed. Check your connection.</button>'; });
  });
  document.addEventListener('click', function (e) { if (!e.target.closest('#results') && !e.target.closest('#searchForm')) $('#results').hidden = true; });

  $('#locateBtn').addEventListener('click', function () {
    if (!navigator.geolocation) { toast('Location is not available on this device'); return; }
    toast('Finding your location…');
    navigator.geolocation.getCurrentPosition(function (p) {
      setSite(p.coords.latitude, p.coords.longitude, null, 'gps');
      if (p.coords.accuracy > 200) toast('Location is approximate (about ' + Math.round(p.coords.accuracy) + ' m). Tap the map to correct it.');
      setTab('site');
    }, function (err) { toast(err.code === 1 ? 'Location permission denied' : 'Could not get your location'); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
  });

  document.querySelector('.panel').addEventListener('click', function (e) {
    var t = e.target.closest('button'); if (!t) return;
    if (t.id === 'refresh') { S.loading = true; renderAll(); refreshBriefing(); }
    else if (t.id === 'saveSite') { db.sites.unshift({ id: uid(), name: S.site.name, lat: S.site.lat, lon: S.site.lon }); save(); toast('Site saved'); }
    else if (t.dataset.site) { var s = db.sites.filter(function (x) { return x.id === t.dataset.site; })[0]; if (s) setSite(s.lat, s.lon, s.name, 'saved'); }
    else if (t.dataset.delsite) { db.sites = db.sites.filter(function (x) { return x.id !== t.dataset.delsite; }); save(); renderAll(); }
    else if (t.id === 'startFly') { setTab('fly'); }
    else if (t.dataset.mark) { S.run.marks[t.dataset.mark] = t.dataset.v; renderFly(); }
    else if (t.id === 'flyBack') { if (!S.run.runStart) { S.run.step--; renderFly(); } }
    else if (t.id === 'flyNext') { if (S.run.step === 4) saveFlight(); else { S.run.step++; renderFly(); $('#tab-fly').scrollTop = 0; } }
    else if (t.id === 'timerBtn') {
      var r = S.run;
      if (r.runStart) { r.segs.push({ start: r.runStart, stop: Date.now() }); r.runStart = 0; }
      else r.runStart = Date.now();
      renderFly();
    }
    else if (t.id === 'exportCsv') exportCsv();
    else if (t.dataset.delac) { if (confirmDelete()) { db.aircraft = db.aircraft.filter(function (a) { return a.id !== t.dataset.delac; }); save(); renderAll(); } }
    else if (t.dataset.delitem) { var p = t.dataset.delitem.split(':'); var a = db.aircraft.filter(function (x) { return x.id === p[0]; })[0]; if (a) { a.items.splice(+p[1], 1); save(); renderAll(); } }
    else if (t.dataset.delpost) { db.postItems.splice(+t.dataset.delpost, 1); save(); renderAll(); }
  });
  function confirmDelete() { return true; }
  document.querySelector('.panel').addEventListener('change', function (e) { if (e.target.id === 'acPick') { S.run.aircraftId = e.target.value; renderFly(); } });
  document.querySelector('.panel').addEventListener('input', function (e) { if (e.target.id === 'runNotes') S.run.notes = e.target.value; });
  document.querySelector('.panel').addEventListener('submit', function (e) {
    e.preventDefault(); var f = e.target; var v = (f.querySelector('input') || {}).value; v = v && v.trim(); if (!v) return;
    if (f.id === 'addAc') db.aircraft.push({ id: uid(), name: v, items: DEFAULT_AIRCRAFT_ITEMS.slice() });
    else if (f.dataset.additem) { var a = db.aircraft.filter(function (x) { return x.id === f.dataset.additem; })[0]; if (a) a.items.push(v); }
    else if (f.dataset.addpost) db.postItems.push(v);
    save(); renderAll();
  });

  // live clock while a timer runs
  setInterval(function () { var c = $('#clock'); if (c && S.run.runStart) { var t = S.run.segs.reduce(function (a, g) { return a + g.stop - g.start; }, 0) + Date.now() - S.run.runStart; c.textContent = dur(t); } }, 500);
  // keep the briefing current: refresh every 10 minutes while a site is open
  setInterval(function () { if (S.site && !S.loading && !S.run.runStart) refreshBriefing(); }, 600000);

  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(function () {});

  renderAll();
  loadLayers();
})();
