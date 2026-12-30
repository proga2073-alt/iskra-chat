"""Pack the earlier checkpoints without duplicating their shared vocabulary."""
import json
from pathlib import Path
import sys

from quantize import quantize


data = Path(__file__).resolve().parents[1] / 'data'
base = json.loads((data / 'base.json').read_text())
archives = {}
for path in map(Path, sys.argv[1:]):
    vocab = json.loads((path / 'vocab.json').read_text())
    config = vocab['config']
    version = vocab['version']
    assert version != base['version'] and version not in archives
    assert all(config[k] == base['config'][k] for k in ('width', 'heads', 'context', 'layers'))
    assert vocab['words'] == base['words'][:config['vocab']]
    archives[version] = {
        'config': config,
        'casing': vocab['casing'],
        'parameters': json.loads((path / 'metrics.json').read_text())['parameters'],
        'weights': quantize(path / 'model.safetensors'),
    }
    print(version, archives[version]['parameters'], config['vocab'])

if not archives:
    raise SystemExit('Pass the directories containing the previous Iskra checkpoints.')
(data / 'archives.json').write_text(json.dumps(archives, ensure_ascii=False, separators=(',', ':')))
