"""Rebuild public inference assets from a local Iskra checkpoint."""
import base64, json, gzip, sys, runpy
from quantize import quantize
from pathlib import Path
import numpy as np
from zipfile import ZipFile
root=Path(sys.argv[1])
weights=root/'weights'
out=Path('data')
def read(name): return json.loads((weights/name).read_text())
def save(name,obj):
    data=json.dumps(obj,ensure_ascii=False,separators=(',',':')).encode()
    (out/name).write_bytes(data)
meta=read("vocab.json")
labels=runpy.run_path(str(root/'iskra/domain.py'))
meta.update(names=labels['NAMES'],rooms=labels['ROOMS'])
meta.pop('transitions')
save('base.json',meta)
params={}
for kind in ['model','practice','extended','subwords']:
    params[kind]=quantize(weights/f'{kind}.safetensors')
    if kind in ('practice','extended'):save(f'{kind}.json',read(f'{kind}.json'))
save('params.json',params)
d=read('deepseek.json')
v=d['model']['vocab']
merges=[]
for i,pair in enumerate(d['model']['merges']):
    a,b=pair.split(' ')
    assert v[a+b]==259+i
    merges.append([v[a],v[b]])
chars=list(range(33,127))+list(range(161,173))+list(range(174,256))
others=[n for n in range(256) if n not in chars]
ids={n:v[chr(n)] for n in chars}
for i,n in enumerate(others):ids[n]=v[chr(256+i)]
save('bpe.json',dict(byte=[ids[i] for i in range(256)],special={t['content']:t['id'] for t in d['added_tokens']},splits=[s['pattern']['Regex'] for s in d['pre_tokenizer']['pretokenizers'][:3]],pairs=base64.b64encode(np.array(merges,dtype='<u4').tobytes()).decode()))
(out/'articles.gz').write_bytes(gzip.compress((root/'lexicon/articles.json').read_bytes(),mtime=0))
for lang in ['ru','en']:
    p=root/f'lexicon/{lang}.zip'
    with ZipFile(p) as z:
        idx=json.loads(z.read('index'))
        chunks=[]
        blob=bytearray()
        for i,k in enumerate(idx['starts']):
            chunk=gzip.compress(z.read(str(i)),compresslevel=5,mtime=0)
            chunks.append([k,len(blob),len(chunk)])
            blob.extend(chunk)
        save(lang+'.json',chunks)
        (Path(sys.argv[2])/(lang+'.bin')).write_bytes(blob)
# Keep common dictionary terms available even on an R2 cache miss.
from bisect import bisect_right
common={}
for lang in ['ru','en']:
    p=root/f'lexicon/{lang}.zip'
    with ZipFile(p) as z:
        starts=json.loads(z.read('index'))['starts']
        from functools import lru_cache
        @lru_cache(maxsize=100)
        def page(i):return json.loads(z.read(str(i)))
        def get(s):
            i=bisect_right(starts,s)-1
            if i>=0:return page(i).get(s)
        terms=set(meta['words'])|set('нейросеть искра дерево кот собака слон машина снег носок компьютер привет солнце дом луна программирование осьминог приветствие человек яблоко байкал любовь кошка свет книга ключ мир apple cat dog light time rain snow water tree car earth hello life cloud model world ai machine learning computer language book sun friend hope love serendipity run bank planet'.split())
        for s in sorted(terms):
            value=get(s)
            if isinstance(value,str):
                if entry:=get(value):
                    common[s]=value
                    common[value]=entry
            elif value:common[s]=value
(out/'common.gz').write_bytes(gzip.compress(json.dumps(common,ensure_ascii=False,separators=(',',':')).encode(),mtime=0))
