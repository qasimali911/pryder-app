#!/usr/bin/env python3
"""Rebuild src/places-local.json: built-in small areas for Kohat + Peshawar.

Source: OpenStreetMap via Overpass API (ODbL, attribution in the JSON and in
src/places.js). Pulls every named place=*, named landuse=residential, and named POI
(amenity/shop/leisure/tourism/public_transport/barrier/railway, junk-filtered) inside
the Kohat District (relation 16499292) and Peshawar District (relation
16487010) administrative boundaries, cleans junk names (houses, plots, bare
numbers), dedupes, then adds a small hand-checked list of well-known areas
OSM does not carry as places (KDA, Miyakhel, Saddar, main roads, ...).
Coordinates for manual entries are approximate area centres from OSM/Nominatim
lookups of landmarks inside the area, noted per entry.

Usage: python3 scripts/build-local-places.py   (needs internet, ~30s)
"""
import json, re, time, unicodedata, urllib.parse, urllib.request
from pathlib import Path

DISTRICTS = [('Kohat', 16499292), ('Peshawar', 16487010)]
OUT = Path(__file__).resolve().parent.parent / 'src' / 'places-local.json'

# name, city, type, lat, lng, aliases  (approximate centres, see docstring)
MANUAL = [
    # Kohat city areas OSM lacks as place=*
    ('Miyakhel', 'Kohat', 'neighbourhood', 33.5558, 71.4398, ['Mian Khel', 'Meyakhel', 'Mia Khel', 'Miankhel']),
    ('Mian Gaan Colony', 'Kohat', 'neighbourhood', 33.5558, 71.4398, ['Mian Gan Colony']),
    ('Umar Colony', 'Kohat', 'neighbourhood', 33.5560, 71.4400, []),
    ('Jangal Khel', 'Kohat', 'neighbourhood', 33.5994, 71.4394, ['Jangalkhel']),
    ('KDA', 'Kohat', 'neighbourhood', 33.6050, 71.4650, ['KDA Kohat', 'Kohat Development Authority']),
    ('Kohat Cantt', 'Kohat', 'neighbourhood', 33.5967, 71.4400, ['Kohat Cantonment']),
    ('Jarma', 'Kohat', 'village', 33.5258, 71.4515, ['Jurma']),
    ('Shakardara', 'Kohat', 'town', 33.2236, 71.5038, ['Skakar Darra', 'Shakar Dara']),
    ('Gumbat', 'Kohat', 'town', 33.4964, 71.6748, ['Seni Gumbat']),
    # Peshawar city areas / main roads riders actually type
    ('Saddar', 'Peshawar', 'neighbourhood', 33.9975, 71.5400, ['Saddar Bazar', 'Saddar Bazaar']),
    ('Peshawar Cantt', 'Peshawar', 'neighbourhood', 33.9986, 71.5338, ['Peshawar Cantonment', 'Cantt']),
    ('Tehkal', 'Peshawar', 'neighbourhood', 34.0083, 71.5193, ['Tehkal Payan', 'Tehkal Bala']),
    ('Hashtnagri', 'Peshawar', 'neighbourhood', 34.0151, 71.5823, []),
    ('Namak Mandi', 'Peshawar', 'neighbourhood', 34.0051, 71.5657, []),
    ('Karkhano Market', 'Peshawar', 'neighbourhood', 33.9981, 71.4224, ['Karkhano']),
    ('Ring Road', 'Peshawar', 'road', 33.9906, 71.5953, ['Peshawar Ring Road']),
    ('Warsak Road', 'Peshawar', 'road', 34.0220, 71.5374, []),
    ('Charsadda Road', 'Peshawar', 'road', 34.0262, 71.5746, []),
    ('Kohat Road', 'Peshawar', 'road', 34.0040, 71.5590, []),
    ('GT Road', 'Peshawar', 'road', 34.0194, 71.6472, ['Grand Trunk Road']),
    ('Dalazak Road', 'Peshawar', 'road', 34.0231, 71.5925, []),
    ('Bara Road', 'Peshawar', 'road', 33.9623, 71.5061, []),
    ('Jamrud Road', 'Peshawar', 'road', 33.9975, 71.4960, ['University Road']),
]

# Granular gates/sectors/phases. approx=True: estimated from OSM landmarks/listings,
# not an exact mapped gate; riders drop exact pin. Gate 2 etc. are exact OSM.
GRANULAR = [
# KDA Kohat gates: Gate 2 exact OSM; Gate1/3 estimated from Peshawar Rd entrances + listings (Sector10/B2; Phase2 near hospital)
("KDA Gate 1","Kohat","gate",33.5965,71.4545,["Gate 1 KDA","KDA Gate No 1","Gate No 1 KDA Kohat"],True),
("KDA Gate 2","Kohat","gate",33.60206,71.45591,["Gate 2 KDA","KDA Gate No 2","Gate No 2 KDA Kohat"],False),
("KDA Gate 3","Kohat","gate",33.6130,71.4675,["Gate 3 KDA","KDA Gate No 3","Gate No 3 KDA Kohat"],True),
("KDA Phase 1","Kohat","phase",33.6035,71.4600,["Phase 1 KDA","KDA Phase One"],True),
("KDA Phase 2","Kohat","phase",33.6110,71.4680,["Phase 2 KDA","KDA Phase Two"],True),
("KDA Sector 4","Kohat","sector",33.6010,71.4580,["Sector 4 KDA","KDA Sector Four"],True),
("KDA Sector 5","Kohat","sector",33.6025,71.4575,["Sector 5 KDA"],True),
("KDA Sector 6","Kohat","sector",33.6060,71.4565,["Sector 6 KDA"],True),
("KDA Sector 9","Kohat","sector",33.60370,71.45940,["Sector 9 KDA","Sector 9 Market KDA"],False),
("KDA Sector 10","Kohat","sector",33.5975,71.4560,["Sector 10 KDA"],True),
("KDA Sector B2","Kohat","sector",33.5985,71.4550,["Sector B2 KDA","B2 KDA"],True),
("KDA Sector E3","Kohat","sector",33.6100,71.4660,["Sector E3 KDA","E3 KDA Phase 2"],True),
("KDA Park","Kohat","landmark",33.60508,71.46101,["KDA Park Kohat"],False),
("KDA Hospital","Kohat","landmark",33.61403,71.47207,["KDA Gov Hospital","KDA Hospital Kohat"],False),
("KDA Main Chowk","Kohat","landmark",33.5970,71.4555,["Main Chowk KDA"],True),
("King Gate Kohat","Kohat","gate",33.58756,71.44255,["King Gate"],False),
("PAF Gate 1 Kohat","Kohat","gate",33.57035,71.44749,["PAF Gate 1"],False),
("Khattak Colony","Kohat","neighbourhood",33.55714,71.44879,["Khatak Colony"],False),
# Hayatabad phases: centroids from OSM sector polygons / phase landmarks, approximate
("Hayatabad Phase 1","Peshawar","phase",33.9785,71.4380,["Phase 1 Hayatabad","Hayatabad Phase One"],True),
("Hayatabad Phase 2","Peshawar","phase",33.9650,71.4410,["Phase 2 Hayatabad"],True),
("Hayatabad Phase 3","Peshawar","phase",33.9800,71.4515,["Phase 3 Hayatabad"],True),
("Hayatabad Phase 4","Peshawar","phase",33.9880,71.4485,["Phase 4 Hayatabad"],True),
("Hayatabad Phase 5","Peshawar","phase",33.9910,71.4360,["Phase 5 Hayatabad"],True),
("Hayatabad Phase 6","Peshawar","phase",33.9540,71.4330,["Phase 6 Hayatabad"],True),
("Hayatabad Phase 7","Peshawar","phase",33.9660,71.4155,["Phase 7 Hayatabad"],True),
("Phase 3 Chowk Hayatabad","Peshawar","landmark",33.99687,71.45951,["Hayatabad Phase 3 Chowk"],False),
("Bilal Market Hayatabad","Peshawar","landmark",33.97920,71.43947,["Bilal Market Phase 1"],False),
("Khattak Market Hayatabad","Peshawar","landmark",33.98838,71.45691,["Khattak Market Phase 3"],False),
("Yousafzai Market Hayatabad","Peshawar","landmark",33.98094,71.45182,["Yousafzai Market Phase 3","Yusafzai Market"],False),
("Super Market Hayatabad","Peshawar","landmark",33.97796,71.43520,["Super Market Phase 1 Hayatabad"],False),
("Tatara Park Hayatabad","Peshawar","landmark",33.98125,71.44433,["Tatara Park"],False),
("Hayatabad Medical Complex","Peshawar","landmark",33.99238,71.44984,["HMC Hayatabad","Hayatabad Hospital"],False),
("Hayatabad Sports Complex","Peshawar","landmark",33.97276,71.44277,[],False),
# Other gated societies, OSM coords
("DHA Peshawar","Peshawar","neighbourhood",34.0600,71.4390,["Defence Housing Authority Peshawar","DHA"],True),
("D Chowk DHA Peshawar","Peshawar","landmark",34.06686,71.44672,["D Chowk DHA"],False),
("Pakistan Chowk DHA Peshawar","Peshawar","landmark",34.05536,71.43093,["Pakistan Chowk DHA"],False),
("Bahria Town Peshawar","Peshawar","neighbourhood",34.04095,71.62884,["Bahria Town"],False),
("Askari 5 Peshawar","Peshawar","neighbourhood",33.99977,71.52185,["Askari V","Askari 5"],False),
]

# Extra spellings for OSM entries (census / local variants)
EXTRA_ALIASES = {
    'Billitang': ['Bilitang'], 'Chorlakki': ['Chorlaki'], 'Chorlakai': ['Chorlaki'],
    'Khairmatoo': ['Kharmatoo', 'Kharmatu'], 'Nusrat Khel': ['Nasrat Khel'],
    'Muhammad Zai': ['Mohammad Zai', 'Mohammadzai'], 'Usterzai Payan': ['Usterzai', 'Ustarzai'],
    'Darmalak Kalay': ['Darmalak'], 'Surgul': ['Sur Gul'], 'Sadal': ['Sudal'],
    'Manduni': ['Mandoori'], 'Sumari': ['Sumary'], 'Dhoda': ['Dhodha'],
    'Ziarat Sheikh Allah Dad': ['Ziarat Allah Dad'], 'Togh Bala': ['Togh'],
    'Pishtakhara': ['Pishtakhara Bala', 'Pishtakhara Payan', 'Peshtakhara'],
    'Hayatabad': ['Hayat Abad'], 'University Town': ['University Town Peshawar'],
    'Gulbahar': ['Gul Bahar'], 'Faqirabad': ['Faqeerabad'],
}

JUNK = re.compile(r'^(house|plot|residence|hostel|hujra|hujrah|single story homes|residential plots|disputed area|free space|housing project|galaxy gate|shah enterprises|forest depot|khurasan refugee camp|shamshattoo afghan refugee camp)$', re.I)
JUNK_CONTAINS = re.compile(r'\b(house|hujra|hujrah|hostel|hostels|flats|plot|plots)\b', re.I)
SKIP_AMENITY = {'parking','bicycle_parking','motorcycle_parking','bench','waste_basket','waste_disposal',
 'recycling','toilets','drinking_water','vending_machine','atm','post_box','telephone','clock','fountain',
 'shower','charging_station','car_wash','car_rental','fuel','bank','bureau_de_change','money_transfer',
 'pharmacy','clinic','dentist','doctors','veterinary','cafe','restaurant','fast_food','bar','pub',
 'internet_cafe','photo_booth','grave_yard','shelter','loading_dock','parking_entrance','parking_space',
 'taxi','bicycle_rental','boat_rental','childcare','kindergarten','language_school','driving_school',
 'music_school','prep_school','training','coworking_space','events_venue','conference_centre',
 'exhibition_centre','social_facility','nursing_home','orphanage','prison','courthouse','fire_station',
 'ranger_station','embassy','townhall','community_centre','library','public_bath','water_point','hunting_stand'}
GENERIC = re.compile(r'^(gate|main gate|masjid|mosque|school|hospital|park|market|bus stop|stop|chowk|ground|college|university|hostel|block|sector|phase|colony|town|village|mohalla|street|road|bazaar|bazar|shop|store|hotel|plaza|centre|center|office|bank|petrol pump|graveyard|cemetery|playground|stadium|library|museum|station)$', re.I)
TYPE_RANK = {'city': 0, 'town': 1, 'suburb': 2, 'neighbourhood': 3, 'quarter': 3, 'borough': 3,
             'village': 4, 'hamlet': 5, 'locality': 6, 'residential': 7, 'road': 3, 'gate': 3, 'sector': 3, 'phase': 3, 'landmark': 3, 'poi': 8, 'school': 8, 'hospital': 8, 'market': 8, 'mosque': 8, 'bus_stop': 8}


def clean_name(raw):
    name = raw.split('/')[0].strip()          # drop Urdu half of "X / اردو"
    name = re.sub(r'\s*\([^)]*\)\s*$', '', name).strip()
    name = re.sub(r'\s*-\s*(Kohat|Peshawar|Village)$', '', name, flags=re.I).strip()
    name = re.sub(r'\s+(Kohat|Peshawar)$', '', name, flags=re.I).strip()
    name = unicodedata.normalize('NFKD', name).encode('ascii', 'ignore').decode()  # Billitang, not Billitāng
    if name.isupper() and len(name) > 4:
        name = name.title()
    return name


def norm(s):
    s = unicodedata.normalize('NFKD', s).encode('ascii', 'ignore').decode().lower()
    return re.sub(r'[^a-z0-9]+', ' ', s).strip()


def fetch(rel):
    q = f"""[out:json][timeout:240];
area({3600000000 + rel})->.a;
(
  nwr["place"]["name"](area.a);
  nwr["landuse"="residential"]["name"](area.a);
  nwr["amenity"]["name"](area.a);
  nwr["shop"~"mall|supermarket|department_store|marketplace"]["name"](area.a);
  nwr["leisure"~"park|playground|sports_centre|stadium|garden"]["name"](area.a);
  nwr["tourism"~"attraction|museum|hotel|zoo|theme_park"]["name"](area.a);
  nwr["public_transport"~"station|stop_position|platform"]["name"](area.a);
  nwr["highway"="bus_stop"]["name"](area.a);
  nwr["railway"~"station|halt"]["name"](area.a);
  nwr["barrier"="gate"]["name"](area.a);
  nwr["aeroway"="aerodrome"]["name"](area.a);
);
out center tags;"""
    data = urllib.parse.urlencode({'data': q}).encode()
    req = urllib.request.Request('https://overpass-api.de/api/interpreter', data=data,
                                 headers={'User-Agent': 'PryderPlacesResearch/1.0'})
    return json.loads(urllib.request.urlopen(req, timeout=300).read())['elements']


def main():
    places = []
    for city, rel in DISTRICTS:
        for e in fetch(rel):
            t = e.get('tags', {})
            raw = t.get('name:en') or t.get('name') or ''
            name = clean_name(raw)
            if t.get('amenity') in SKIP_AMENITY:
                continue
            ptype = t.get('place') or ('residential' if t.get('landuse') == 'residential' else None)
            if not ptype:
                am = t.get('amenity') or ''
                if am in ('school', 'college', 'university'): ptype = 'school'
                elif am in ('hospital',): ptype = 'hospital'
                elif am in ('marketplace',) or t.get('shop'): ptype = 'market'
                elif am == 'place_of_worship': ptype = 'mosque'
                elif t.get('highway') == 'bus_stop' or t.get('public_transport') or t.get('railway'): ptype = 'bus_stop'
                elif t.get('barrier') == 'gate': ptype = 'gate'
                else: ptype = 'poi'
            if ptype in ('plot', 'isolated_dwelling', 'farm', 'allotments'):
                continue
            if not name or len(norm(name)) < 3 or norm(name).isdigit():
                continue
            if not re.search(r'[A-Za-z]', name):      # Urdu-only names: keep only if name:en existed
                continue
            if JUNK.match(name) or GENERIC.match(name):
                continue
            if ptype in ('residential', 'poi', 'school', 'mosque') and JUNK_CONTAINS.search(name):
                continue
            if re.match(r'^[A-Z] - Block$', name) or re.match(r'^Sector [A-Z]-\d+$', name):
                continue
            if len(name) > 70:  # sentence-like junk names
                continue
            lat = e.get('lat', (e.get('center') or {}).get('lat'))
            lng = e.get('lon', (e.get('center') or {}).get('lon'))
            if lat is None or lng is None:
                continue
            aliases = set()
            for key in ('alt_name', 'old_name', 'name:en'):
                if t.get(key) and clean_name(t[key]) != name:
                    aliases.add(clean_name(t[key]))
            aliases.update(EXTRA_ALIASES.get(name, []))
            places.append({'name': name, 'city': city, 'type': ptype,
                           'lat': round(float(lat), 5), 'lng': round(float(lng), 5),
                           'aliases': sorted(a for a in aliases if a and norm(a) != norm(name))})
        time.sleep(2)

    for name, city, ptype, lat, lng, aliases in MANUAL:
        places.append({'name': name, 'city': city, 'type': ptype, 'lat': lat, 'lng': lng, 'aliases': aliases})
    for name, city, ptype, lat, lng, aliases, approx in GRANULAR:
        entry = {'name': name, 'city': city, 'type': ptype, 'lat': lat, 'lng': lng, 'aliases': aliases}
        if approx:
            entry['approx'] = True
        places.append(entry)
    # Hayatabad sector aliases: F=Phase 6, G/H=Phase 2, J/K=Phase 3, E=Phase 7
    phase_of = {'F': 6, 'G': 2, 'H': 2, 'J': 3, 'K': 3, 'E': 7}
    for entry in places:
        if entry['name'].startswith('Sector ') and 'Hayatabad' in entry['name']:
            code = entry['name'].split()[1]
            letter, num = code[0], code.split('-')[-1]
            for alias in (f'{letter}{num} Hayatabad', f'Sector {letter}{num} Hayatabad',
                          f"Hayatabad Phase {phase_of.get(letter, '')} Sector {code}".strip()):
                if alias and alias not in entry['aliases']:
                    entry['aliases'].append(alias)

    # Dedupe: same city + normalized name within ~2km -> keep best-ranked type.
    places.sort(key=lambda p: TYPE_RANK.get(p['type'], 9))
    kept = []
    for p in places:
        dup = next((k for k in kept if k['city'] == p['city'] and norm(k['name']) == norm(p['name'])
                    and abs(k['lat'] - p['lat']) < 0.02 and abs(k['lng'] - p['lng']) < 0.02), None)
        if dup:
            dup['aliases'] = sorted(set(dup['aliases']) | set(p['aliases']))
        else:
            kept.append(p)
    # Near-duplicate POIs: 'Bilal Market Hayatabad' vs OSM 'Bilal Market Phase-1'
    # within ~1km with one name containing the other's core tokens -> merge.
    POI_TYPES = {'poi', 'school', 'market', 'mosque', 'bus_stop', 'hospital', 'landmark'}
    merged = []
    for p in kept:
        if p['type'] not in POI_TYPES:
            merged.append(p); continue
        dup = None
        for k in merged:
            if k['type'] not in POI_TYPES or k['city'] != p['city'] or abs(k['lat'] - p['lat']) > 0.01 or abs(k['lng'] - p['lng']) > 0.01:
                continue
            a, b = set(norm(k['name']).split()), set(norm(p['name']).split())
            core = a & b
            if len(core) >= 2 and len(core) >= min(len(a), len(b)) - 1:
                dup = k; break
        if dup:
            dup['aliases'] = sorted(set(dup['aliases']) | set(p['aliases']) | {p['name']})
        else:
            merged.append(p)
    kept = merged
    kept.sort(key=lambda p: (p['city'], norm(p['name'])))

    doc = {
        'source': 'OpenStreetMap contributors (ODbL) via Overpass, Kohat + Peshawar district boundaries, plus hand-checked manual additions incl. granular gates/sectors/phases (approx=true where estimated from OSM landmarks); rebuild with backend/scripts/build-local-places.py',
        'places': kept,
    }
    OUT.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + '\n')
    from collections import Counter
    print(len(kept), Counter(p['city'] for p in kept), Counter(p['type'] for p in kept))


if __name__ == '__main__':
    main()
