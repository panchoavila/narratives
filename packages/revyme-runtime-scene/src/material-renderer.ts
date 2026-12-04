import type { MaterialSettings } from './material-config';

/** An image surface, not a scene/mesh material: no DOM capture or private editor dependency. */
export function createMaterialRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: false, antialias: false });
  if (!gl) throw Error('Material requires WebGL2');
  const shaders: WebGLShader[] = [];
  let program: WebGLProgram | null = null, texture: WebGLTexture | null = null;
  const dispose = () => {
    shaders.forEach(shader => gl.deleteShader(shader));
    if (texture) gl.deleteTexture(texture);
    if (program) gl.deleteProgram(program);
  };
  try {
    const compile = (kind: number, source: string) => {
      const shader = gl.createShader(kind);
      if (!shader) throw Error('Material shader allocation failed');
      shaders.push(shader); gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader) || 'Material shader error');
      return shader;
    };
    const vertex = compile(gl.VERTEX_SHADER, `#version 300 es
      out vec2 uv;
      void main() { vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); uv=p; gl_Position=vec4(p*2.-1.,0.,1.); }
    `);
    const fragment = compile(gl.FRAGMENT_SHADER, `#version 300 es
      precision highp float;
      in vec2 uv; out vec4 color;
      uniform sampler2D photo;
      uniform vec2 size, imageSize, pointer;
      uniform vec4 tint;
      uniform float fit, time, intensity, colorize, scanlines, lineDensity, dispersion, distortion, grain, iridescence;
      float noise(vec2 p) { return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
      vec4 samplePhoto(vec2 p) { return texture(photo,clamp(p,0.,1.)); }
      void main() {
        vec2 p=vec2(uv.x,1.-uv.y);
        float aspect=size.x/size.y, imageAspect=imageSize.x/imageSize.y;
        vec2 scale=vec2(1.);
        if(fit<.5) scale=aspect>imageAspect ? vec2(1.,imageAspect/aspect) : vec2(aspect/imageAspect,1.);
        else if(fit<1.5) scale=aspect>imageAspect ? vec2(aspect/imageAspect,1.) : vec2(1.,imageAspect/aspect);
        p=(p-.5)*scale+.5;
        if(any(lessThan(p,vec2(0.))) || any(greaterThan(p,vec2(1.)))) { color=vec4(0.); return; }
        vec4 base=samplePhoto(p);
        float phase=p.y*lineDensity*6.283185;
        float sweep=sin(phase*.08-time*1.7)*sin(phase*.31+time*.8);
        vec2 q=p+vec2(sweep*.012*distortion,0.);
        vec2 split=vec2(.002+abs(pointer.x)*.008,.001*pointer.y)*dispersion;
        vec4 center=samplePhoto(q);
        vec3 rgb=vec3(samplePhoto(q+split).r,center.g,samplePhoto(q-split).b);
        float luma=dot(rgb,vec3(.2126,.7152,.0722));
        vec3 holo=mix(rgb,tint.rgb*(.12+luma*1.25),colorize*tint.a);
        vec3 spectrum=.5+.5*cos(6.283185*(q.x*.7+q.y*.3+pointer.x*.18+time*.035+vec3(0.,.33,.67)));
        holo+=spectrum*iridescence*(.12+luma*.4);
        holo*=1.-scanlines*(.2+.25*(.5+.5*sin(phase-time*3.)));
        float band=pow(.5+.5*sin(q.y*9.-time*.9),16.);
        holo+=tint.rgb*tint.a*band*.12*scanlines;
        holo+=(noise(floor(uv*size/2.)+floor(time*12.))-.5)*grain*.22;
        color=vec4(mix(base.rgb,clamp(holo,0.,1.),intensity),base.a);
      }
    `);
    program = gl.createProgram();
    if (!program) throw Error('Material program allocation failed');
    gl.attachShader(program, vertex); gl.attachShader(program, fragment); gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program) || 'Material link error');
    texture = gl.createTexture();
    if (!texture) throw Error('Material texture allocation failed');
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const locations = Object.fromEntries(['photo', 'size', 'imageSize', 'pointer', 'tint', 'fit', 'time', 'intensity', 'colorize', 'scanlines', 'lineDensity', 'dispersion', 'distortion', 'grain', 'iridescence'].map(name => [name, gl.getUniformLocation(program!, name)]));
    const maxSize = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
    let imageWidth = 1, imageHeight = 1;
    let tint: [number, number, number, number] = [103 / 255, 232 / 255, 249 / 255, 1];
    const swatch = canvas.ownerDocument.createElement('canvas'); swatch.width = swatch.height = 1;
    const colorContext = swatch.getContext('2d', { willReadFrequently: true });
    return {
      setTint(color: string) {
        if (!colorContext) return;
        colorContext.clearRect(0, 0, 1, 1); colorContext.fillStyle = '#67e8f9';
        colorContext.fillStyle = color; colorContext.fillRect(0, 0, 1, 1);
        tint = Array.from(colorContext.getImageData(0, 0, 1, 1).data, value => value / 255) as typeof tint;
      },
      upload(image: HTMLImageElement) {
        imageWidth = image.naturalWidth; imageHeight = image.naturalHeight;
        // Bound GPU texture memory as well as the drawing buffer; upload only on source changes.
        const scale = Math.min(1, maxSize / Math.max(imageWidth, imageHeight), Math.sqrt(4_000_000 / (imageWidth * imageHeight)));
        let source: TexImageSource = image;
        if (scale < 1) {
          const scratch = canvas.ownerDocument.createElement('canvas');
          scratch.width = Math.max(1, Math.round(imageWidth * scale)); scratch.height = Math.max(1, Math.round(imageHeight * scale));
          const ctx = scratch.getContext('2d'); if (!ctx) throw Error('Material image resize failed');
          ctx.drawImage(image, 0, 0, scratch.width, scratch.height); source = scratch;
        }
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        if (gl.getError() !== gl.NO_ERROR) throw Error('Material image upload failed');
      },
      render(width: number, height: number, dpr: number, config: MaterialSettings, fit: string, time: number, pointer: readonly [number, number]) {
        const ratio = Math.min(dpr || 1, 2, Math.sqrt(4_000_000 / (width * height)), maxSize / Math.max(width, height));
        const w = Math.max(1, Math.round(width * ratio)), h = Math.max(1, Math.round(height * ratio));
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        gl.viewport(0, 0, w, h); gl.useProgram(program); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.uniform1i(locations.photo, 0); gl.uniform2f(locations.size, width, height);
        gl.uniform2f(locations.imageSize, imageWidth, imageHeight); gl.uniform2f(locations.pointer, ...pointer);
        gl.uniform4f(locations.tint, ...tint);
        gl.uniform1f(locations.fit, fit === 'contain' ? 1 : fit === 'fill' ? 2 : 0);
        gl.uniform1f(locations.time, time);
        for (const key of ['intensity', 'colorize', 'scanlines', 'lineDensity', 'dispersion', 'distortion', 'grain', 'iridescence'] as const) gl.uniform1f(locations[key], config[key]);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
      dispose,
    };
  } catch (error) { dispose(); throw error; }
}
