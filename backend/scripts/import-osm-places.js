// Refresh backend/src/places-local.json from OpenStreetMap (ODbL 1.0).
// Data: (c) OpenStreetMap contributors https://www.openstreetmap.org/copyright
// Usage: node backend/scripts/import-osm-places.js  (needs internet; Overpass API)
'use strict';
const fs = require('fs'); const path = require('path');
const BOXES = { Peshawar: [33.88,71.38,34.12,71.72], Kohat: [33.45,71.30,33.72,71.60] };
const norm = s => s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
async function main(){
  const file = path.join(__dirname,'..','src','places-local.json');
  const old = JSON.parse(fs.readFileSync(file,'utf8')).places;
  const seen = new Map(old.map(p=>[norm(p.name)+'|'+p.city,p]));
  for (const [city,[s,w,n,e]] of Object.entries(BOXES)) {
    const q = `[out:json][timeout:120];(way["highway"]["name"](${s},${w},${n},${e});node["place"~"neighbourhood|suburb|quarter|village|hamlet|locality"]["name"](${s},${w},${n},${e});nwr["amenity"~"hospital|school|college|university|marketplace|bus_station|place_of_worship"]["name"](${s},${w},${n},${e});nwr["shop"]["name"](${s},${w},${n},${e}););out center tags;`;
    const res = await fetch('https://overpass-api.de/api/interpreter',{method:'POST',headers:{'User-Agent':'Pryder/1.0 places import'},body:new URLSearchParams({data:q})});
    if(!res.ok) throw new Error('Overpass HTTP '+res.status);
    const data = await res.json(); const groups = new Map();
    for (const el of data.elements) {
      const t=el.tags||{}; const name=(t['name:en']||t.name||'').trim();
      const lat=el.lat??el.center?.lat, lng=el.lon??el.center?.lon;
      if(!name||lat==null||!/[A-Za-z]/.test(name)) continue;
      const type=t.highway?'street':t.place?t.place:t.amenity==='place_of_worship'?'mosque':['school','college','university'].includes(t.amenity)?'school':t.amenity==='hospital'?'hospital':(t.shop||['marketplace','bus_station'].includes(t.amenity))?'market':'poi';
      const k=norm(name)+'|'+city+'|'+type;
      if(!groups.has(k)) groups.set(k,[]); groups.get(k).push({lat,lng,name,type});
    }
    for (const pts of groups.values()) {
      const p=pts[0]; const k=norm(p.name)+'|'+city; if(seen.has(k)) continue;
      seen.set(k,{name:p.name,city,type:p.type,lat:+(pts.reduce((a,x)=>a+x.lat,0)/pts.length).toFixed(5),lng:+(pts.reduce((a,x)=>a+x.lng,0)/pts.length).toFixed(5),aliases:[]});
    }
  }
  const places=[...seen.values()].sort((a,b)=>a.city.localeCompare(b.city)||a.name.localeCompare(b.name));
  fs.writeFileSync(file,JSON.stringify({source:'OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)',places}));
  console.log('places',places.length);
}
main().catch(e=>{console.error(e);process.exit(1);});
