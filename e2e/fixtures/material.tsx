import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
// Exercise the generated distribution a site receives, independently of the editor's shim.
import { RevymeMaterial } from '../../packages/revyme-runtime-scene/dist/index.js';

function Demo() {
  const [mounted, setMounted] = useState(true), [playing, setPlaying] = useState(true);
  return <main style={{ padding: 32, minHeight: '220vh', background: '#061219', color: '#d8f8ff', fontFamily: 'sans-serif' }}>
    <h1>Material / Hologram</h1>
    <div style={{ display: 'flex', gap: 12, marginBottom: 24 }}>
      <button onClick={() => setPlaying(!playing)}>{playing ? 'Pause' : 'Play'}</button>
      <button onClick={() => setMounted(!mounted)}>{mounted ? 'Unmount' : 'Mount'}</button>
    </div>
    <div id="comparison" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 24 }}>
      <div><p>Original</p><img src="/material-test.svg" alt="Original image" style={{ width: '100%', height: 400, objectFit: 'contain', background: '#000' }} /></div>
      <div><p>Hologram</p>{mounted && <RevymeMaterial image="/material-test.svg" alt="Material image" imageFit="contain" playing={playing} style={{ width: '100%', height: 400, background: '#000' }} />}</div>
    </div>
  </main>;
}
createRoot(document.getElementById('app')!).render(<Demo />);
