#!/usr/bin/env python3
"""Rebuild src/places-local.json: built-in small areas for Kohat + Peshawar.

Source: OpenStreetMap via Overpass API (ODbL, attribution in the JSON and in
src/places.js). Pulls every named place=* and named landuse=residential inside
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
TYPE_RANK = {'city': 0, 'town': 1, 'suburb': 2, 'neighbourhood': 3, 'quarter': 3, 'borough': 3,
             'village': 4, 'hamlet': 5, 'locality': 6, 'residential': 7, 'road': 3}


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
            ptype = t.get('place') or 'residential'
            if ptype in ('plot', 'isolated_dwelling', 'farm', 'allotments'):
                continue
            if not name or len(norm(name)) < 3 or norm(name).isdigit():
                continue
            if not re.search(r'[A-Za-z]', name):      # Urdu-only names: keep only if name:en existed
                continue
            if JUNK.match(name) or (ptype == 'residential' and JUNK_CONTAINS.search(name)):
                continue
            if re.match(r'^[A-Z] - Block$', name) or re.match(r'^Sector [A-Z]-\d+$', name):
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
    kept.sort(key=lambda p: (p['city'], norm(p['name'])))

    doc = {
        'source': 'OpenStreetMap contributors (ODbL) via Overpass, Kohat + Peshawar district boundaries, plus hand-checked manual additions; rebuild with backend/scripts/build-local-places.py',
        'places': kept,
    }
    OUT.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + '\n')
    from collections import Counter
    print(len(kept), Counter(p['city'] for p in kept), Counter(p['type'] for p in kept))


if __name__ == '__main__':
    main()
