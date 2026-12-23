"""Compile the typed demo and make an offline, self-contained HTML file."""
from pathlib import Path
import shutil
import subprocess

root = Path(__file__).resolve().parent
tsc = root / 'node_modules' / 'typescript' / 'bin' / 'tsc'
if not tsc.exists():
    raise SystemExit('Run npm ci in the project root before rebuilding.')
subprocess.run(['node', str(tsc), '--project', str(root / 'tsconfig.json')], cwd=root, check=True)
vendor = root / 'vendor'
vendor.mkdir(exist_ok=True)
for package, source, destination in [
    ('react', 'umd/react.production.min.js', 'react.production.min.js'),
    ('react-dom', 'umd/react-dom.production.min.js', 'react-dom.production.min.js'),
]:
    shutil.copyfile(root / 'node_modules' / package / source, vendor / destination)
    shutil.copyfile(root / 'node_modules' / package / 'LICENSE', vendor / (package + '-LICENSE.txt'))
stylesheets = (
    'style.css', 'graph.css', 'artifacts.css', 'canvases.css', 'learning-modules.css',
    'theme.css', 'theme-content.css', 'care.css',
)
css = '\n'.join((root / name).read_text(encoding='utf-8') for name in stylesheets)
html = '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#11151c"><title>用以致学 V4 · 让探索自由生长</title><style>' + css + '</style></head><body><div id="root"></div>'
for path in [vendor / 'react.production.min.js', vendor / 'react-dom.production.min.js']:
    html += '<script>' + path.read_text(encoding='utf-8').replace('</script', '<\\/script') + '</script>'
html += '<script>const ReactDOMClient=ReactDOM;</script><script>' + (root / 'app.js').read_text(encoding='utf-8').replace('</script', '<\\/script') + '</script>'
html += '\n</body></html>'
(root / 'index.html').write_text(html, encoding='utf-8', newline='\n')
print(f'Built offline index.html ({len(html.encode()) // 1024} KiB)')
