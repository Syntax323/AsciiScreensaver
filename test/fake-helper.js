// Stand-in for helpers/winhelper.ps1 when testing on non-Windows machines.
// QUNS comes from the file in FAKE_QUNS_FILE (default 5 = nothing fullscreen).
const fs = require('fs');
const art = process.env.FAKE_ART ? fs.readFileSync(process.env.FAKE_ART).toString('base64') : null;
const playing = process.env.FAKE_PLAYING !== '0';
let lastKey = null, buf = '';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
out({ type: 'ready', media: true });
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const [cmd, idS, arg] = buf.slice(0, i).trim().split(' '); buf = buf.slice(i + 1);
    const id = +idS || 0;
    if (cmd === 'state') {
      let q = 5; try { q = +fs.readFileSync(process.env.FAKE_QUNS_FILE, 'utf8').trim() || 5; } catch {}
      let full = []; try { full = JSON.parse(fs.readFileSync(process.env.FAKE_FS_FILE, 'utf8')); } catch {}
      out({ id, type: 'state', quns: q, fullscreen: full });
    } else if (cmd === 'media') {
      const key = 'fake|Midnight Static Over The Harbor Lights|The Phosphor Ensemble|Signals From Afar';
      const m = { id, type: 'media', playing, kind: 'music', title: 'Midnight Static Over The Harbor Lights',
        artist: 'The Phosphor Ensemble', album: 'Signals From Afar', key, art: key !== lastKey ? art : null };
      lastKey = key; out(m);
    } else if (cmd === 'unlayer') {
      out({ id, type: 'unlayer', wasLayered: process.env.FAKE_FADE === '1', layered: false, hwnd: arg });
    } else if (cmd === 'layer') {
      out({ id, type: 'layer', wasLayered: false, hwnd: arg });
    } else if (cmd === 'resetart') { lastKey = null; out({ id, type: 'ok' }); }
    else if (cmd === 'quit') process.exit(0);
  }
});
process.stdin.on('end', () => process.exit(0));
