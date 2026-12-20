"""Combine work/desc_*.tsv into data/descriptions.json and report coverage."""
import glob, json, re

def key(name):
    return re.sub(r'[^\w]+', ' ', name.lower()).strip()

desc = {}
for f in sorted(glob.glob('work/desc_*.tsv')):
    for line in open(f, encoding='utf-8'):
        line = line.rstrip('\n')
        if not line.strip():
            continue
        k, _, t = line.partition('\t')
        if t:
            desc[k.strip()] = t.strip()

places = json.load(open('data/places.json', encoding='utf-8'))
items = places['places'] if isinstance(places, dict) else places
keys = {key(p['name']) for p in items}
missing = sorted(keys - desc.keys())
extra = sorted(desc.keys() - keys)
print('descriptions', len(desc), 'place keys', len(keys), 'missing', len(missing), 'extra', len(extra))
print('missing sample', missing[:30])
print('extra sample', extra[:30])
json.dump(desc, open('data/descriptions.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=0, sort_keys=True)
