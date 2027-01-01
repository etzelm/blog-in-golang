// A recording WebGL2 double. Constants are their own names; create* return
// tagged objects; uniforms are parsed from the shader sources so programs
// expose the same names the real driver would.

export function mockGL(o = {}) {
  const calls = [];
  const log = (name, args) => calls.push([name, ...args]);
  let completion = 0;
  const own = {
    calls,
    drawingBufferWidth: 1280,
    drawingBufferHeight: 800,
    getParameter: (p) => (p === "MAX_VERTEX_TEXTURE_IMAGE_UNITS" ? (o.vtf ?? 4) : p === (o.debugInfo ? "UNMASKED_RENDERER_WEBGL" : "RENDERER") ? o.renderer : 0),
    getExtension: (n) => {
      if (n === "WEBGL_debug_renderer_info") return o.debugInfo ? { UNMASKED_RENDERER_WEBGL: "UNMASKED_RENDERER_WEBGL" } : null;
      return n === "KHR_parallel_shader_compile" && o.parallel !== false ? { COMPLETION_STATUS_KHR: "COMPLETION_STATUS_KHR" } : null;
    },
    getProgramParameter: (p, pname) => {
      if (pname === "LINK_STATUS") return o.link !== false;
      if (pname === "ACTIVE_UNIFORMS") return p.names.length;
      if (pname === "COMPLETION_STATUS_KHR") return ++completion > (o.wait ?? 2);
      throw new Error("unexpected program parameter " + pname);
    },
    getActiveUniform: (p, i) => ({ name: p.names[i] }),
    getUniformLocation: (p, name) => ({ name }),
    getAttribLocation: (p, name) => ["aPos", "aK"].indexOf(name),
    getShaderInfoLog: () => "shader log",
    getProgramInfoLog: () => "program log",
    createShader: (type) => ({ kind: "shader", type, src: "" }),
    shaderSource: (s, src) => { s.src = src; log("shaderSource", [s, src]); },
    createProgram: () => ({ kind: "program", shaders: [], names: [] }),
    attachShader: (p, s) => {
      p.shaders.push(s);
      for (const m of s.src.matchAll(/uniform\s+\w+\s+(\w+)\s*(\[\d+\])?\s*;/g)) {
        const n = m[2] ? m[1] + "[0]" : m[1];
        if (!p.names.includes(n)) p.names.push(n);
      }
    },
    readPixels: (...a) => { log("readPixels", a); o.onSync && o.onSync(); },
    // a fence is passed as soon as it is asked about
    getSyncParameter: () => "SIGNALED",
  };
  return new Proxy(own, {
    get(t, k) {
      if (k in t) return t[k];
      if (typeof k !== "string") return undefined;
      if (/^[A-Z][A-Z0-9_]*$/.test(k)) return k;
      if (k.startsWith("create")) return (...a) => { log(k, a); return { kind: k.slice(6).toLowerCase() }; };
      return (...a) => { log(k, a); };
    },
  });
}

export const called = (gl, name) => gl.calls.filter((c) => c[0] === name);
