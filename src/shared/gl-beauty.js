/**
 * Shared WebGL plumbing for the beauty pass.
 *
 * createBeautyPipeline() encapsulates everything the beauty shader needs:
 * quad buffer, input texture (unit 0), cheek-mask texture (unit 1), compiled
 * program, cached uniforms. Used by BOTH the extension (injected.js) and the
 * automated test harness so uniform wiring can never diverge.
 */

import { VERT_SRC, BEAUTY_FRAG } from './beauty-shader.js';

export function compileShader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    console.error('[AIWebcam] Shader compile error:', gl.getShaderInfoLog(s));
  }
  return s;
}

export function createProgram(gl, vSrc, fSrc) {
  const p = gl.createProgram();
  gl.attachShader(p, compileShader(gl, gl.VERTEX_SHADER, vSrc));
  gl.attachShader(p, compileShader(gl, gl.FRAGMENT_SHADER, fSrc));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    console.error('[AIWebcam] Program link error:', gl.getProgramInfoLog(p));
  }
  return p;
}

function createTexture(gl) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return tex;
}

export function createBeautyPipeline(gl) {
  // CCW quad covering clip-space [-1,1]x[-1,1], UV [0,1]x[0,1]
  const quadBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
    -1, -1,  0, 0,
     1, -1,  1, 0,
    -1,  1,  0, 1,
     1,  1,  1, 1,
  ]), gl.STATIC_DRAW);

  const texInput = createTexture(gl);
  const texCheekMask = createTexture(gl);
  const program = createProgram(gl, VERT_SRC, BEAUTY_FRAG);

  const uniforms = {
    texture:    gl.getUniformLocation(program, 'u_texture'),
    cheekMask:  gl.getUniformLocation(program, 'u_cheekMask'),
    resolution: gl.getUniformLocation(program, 'u_resolution'),
    strength:   gl.getUniformLocation(program, 'u_strength'),
    debugMode:  gl.getUniformLocation(program, 'u_debugMode'),
  };

  function bindQuad(prog) {
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    const posLoc = gl.getAttribLocation(prog, 'a_position');
    const texLoc = gl.getAttribLocation(prog, 'a_texCoord');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(texLoc);
    gl.vertexAttribPointer(texLoc, 2, gl.FLOAT, false, 16, 8);
  }

  function uploadInput(source) {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texInput);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  function uploadCheekMask(source) {
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texCheekMask);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  function render(w, h, strength, debugMode) {
    bindQuad(program);
    gl.uniform1i(uniforms.texture, 0);
    gl.uniform1i(uniforms.cheekMask, 1);
    gl.uniform2f(uniforms.resolution, w, h);
    gl.uniform1f(uniforms.strength, strength);
    gl.uniform1f(uniforms.debugMode, debugMode || 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  return {
    program,
    quadBuffer,
    texInput,
    texCheekMask,
    bindQuad,
    uploadInput,
    uploadCheekMask,
    render,
  };
}
