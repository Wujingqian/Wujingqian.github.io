const root = document.documentElement;
const nav = document.querySelector("nav");
const burger = document.querySelector(".hamburger");
const appearance = document.querySelector(".appearance");

function switchMenu(open) {
  nav.classList.toggle("open", open);
  burger.setAttribute("aria-expanded", String(open));
}

burger.addEventListener("click", () => switchMenu(!nav.classList.contains("open")));
nav.addEventListener("click", () => switchMenu(false));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && nav.classList.contains("open")) {
    switchMenu(false);
    burger.focus();
  }
});

appearance.addEventListener("click", () => {
  const dark = root.dataset.theme !== "dark";
  root.dataset.theme = dark ? "dark" : "light";
  const preview = document.querySelector(".still img");
  if (preview) preview.srcset = preview.srcset.replace(/bunny-(dark|light)/g, dark ? "bunny-dark" : "bunny-light");
  appearance.setAttribute("aria-pressed", String(dark));
  document.querySelector('[name="theme-color"]').content = dark ? "#19171c" : "#fcfbf9";
});

// Same indices, winding and vertex order in both passes. Each group of
// adjacent triangles shares a centre and a path along the opposite rim.
function scanLayout(bytes, stride) {
  const header = new DataView(bytes.buffer, bytes.byteOffset);
  if (header.getUint32(0, true) !== 0x314d5350) throw new Error("Invalid scan");
  const n = header.getUint32(4, true),
    faces = header.getUint32(8, true),
    fans = header.getUint32(12, true);
  if (!n || n > 65536 || !fans || fans > faces || faces > 200000) throw new Error("Invalid scan counts");
  const start = 16 + 5 * fans + 2 * faces;
  const base = start + n * (stride + 2);
  const end = base + 4 * n;
  const v = new Float32Array(n * stride),
    f = new Uint16Array(faces * 3);
  function topology(b) {
    const rim = 16 + 3 * fans,
      count = fans + faces;
    let center = 0,
      cursor = 0,
      next = 0;
    const read = () => center + b[rim + cursor] + 256 * b[rim + count + cursor++];
    for (let j = 0; j < fans; j++) {
      center += b[16 + j] + 256 * b[16 + fans + j];
      let a = read();
      for (let k = b[16 + 2 * fans + j]; k > 0; k--) {
        const c = read();
        if (a >= n || c >= n) throw new Error("Invalid scan index");
        f[next++] = center;
        f[next++] = a;
        f[next++] = c;
        a = c;
      }
    }
    if (next !== f.length) throw new Error("Invalid triangle count");
  }
  function vertices(b, full) {
    for (let axis = 0; axis < 3; axis++) {
      let upper = 0;
      const plane = start + axis * n;
      for (let i = 0; i < n; i++) {
        upper = (upper + b[plane + i]) & 255;
        const q = (upper << 12) + (b[plane + 3 * n + i] << 8) + (full ? b[base + axis * n + i] : 127.5);
        v[i * stride + axis] = q / 524287.5 - 1;
      }
    }
    // Octahedral coordinates restore unit normals without a third channel.
    for (let i = 0, j = 0; i < n; i++, j += stride) {
      const fine = b[base + 3 * n + i];
      let x = (16 * b[start + 6 * n + i] + (full ? fine >> 4 : 7.5)) / 2047.5 - 1;
      let y = (16 * b[start + 7 * n + i] + (full ? fine & 15 : 7.5)) / 2047.5 - 1;
      const z = 1 - Math.abs(x) - Math.abs(y);
      const fold = Math.max(-z, 0);
      x += x >= 0 ? -fold : fold;
      y += y >= 0 ? -fold : fold;
      const scale = 1 / Math.sqrt(x * x + y * y + z * z);
      v[j + 3] = x * scale;
      v[j + 4] = y * scale;
      v[j + 5] = z * scale;
      if (stride === 7) v[j + 6] = b[start + 8 * n + i] / 255;
    }
  }
  return { base, end, v, f, vertices, topology };
}

// Deliver an interactive scan from the first part of a single response.
// A fast cache hit skips the intermediate render. Camera and controls stay
// mounted when the final 8 position bits and 4 normal bits arrive.
async function loadMesh(file, stride, host, mount) {
  const response = await fetch("/assets/research/prism/" + file, { priority: stride === 6 ? "high" : "auto" });
  if (!response.ok) throw new Error(file + " returned " + response.status);
  const reader = response.body?.getReader();
  let packed = new Uint8Array(16),
    used = 0,
    scan,
    refine;
  const started = performance.now();
  while (true) {
    const chunk = reader ? await reader.read() : { value: new Uint8Array(await response.arrayBuffer()) };
    if (chunk.done) break;
    const bytes = chunk.value;
    if (!scan && used + bytes.length >= 16) {
      packed.set(bytes.subarray(0, 16 - used), used);
      scan = scanLayout(packed, stride);
      const header = packed;
      packed = new Uint8Array(scan.end);
      packed.set(header);
    }
    packed.set(bytes, used);
    used += bytes.length;
    if (scan && !refine && used >= scan.base && used < scan.end && performance.now() - started > 60) {
      scan.topology(packed);
      scan.vertices(packed, false);
      refine = mount(scan);
      host.dataset.detail = "base";
      host.setAttribute("aria-busy", "false");
    }
    if (!reader) break;
  }
  if (!scan || used !== scan.end) throw new Error("Incomplete " + file);
  if (!refine) scan.topology(packed);
  scan.vertices(packed, true);
  if (refine) refine();
  else mount(scan);
  host.dataset.detail = "full";
  host.setAttribute("aria-busy", "false");
}
function modelError(host, error) {
  if (!host.dataset.detail) host.classList.add("model-unavailable");
  host.setAttribute("aria-busy", "false");
  console.error(error);
}
// The Stanford Bunny. Geometry from the Stanford University Computer Graphics Laboratory.
// https://graphics.stanford.edu/data/3Dscanrep/
const viewer = document.querySelector(".viewer");
const heroReady = loadMesh("bunny-v2.bin", 6, viewer, mountBunny).catch((error) => modelError(viewer, error));
function mountBunny({ v: vertices, f: faces }) {
  const canvas = document.querySelector(".viewer canvas");
  const ctx = canvas.getContext("2d");
  const blend = document.querySelector("#blend");
  const wireButton = document.querySelector("#wire");
  const resetButton = document.querySelector("#reset-view");
  const initialBlend = blend.defaultValue;
  let wireframe = false,
    wireFaces;
  const vertexCount = vertices.length / 6;
  const screenX = new Float32Array(vertexCount);
  const screenY = new Float32Array(vertexCount);
  const depth = new Float32Array(vertexCount);
  const shade = new Float32Array(vertexCount);
  const scatter = new Float32Array(vertexCount);
  const jitter = new Float32Array(vertexCount);
  const size = new Float32Array(vertexCount);
  const clamp = (value) => Math.max(0, Math.min(1, value));
  const initialYaw = -0.09;
  const initialPitch = 0.06;
  let yaw = initialYaw,
    pitch = initialPitch;
  let width, height, scale, frame, distance, surface, resolution, edges;
  let queued = false,
    needsGeometry = false;

  // Stable samples keep the specks attached to their 3D positions when the model turns.
  let seed = 117;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  for (let i = 0; i < vertexCount; i++) {
    scatter[i] = Math.pow(random(), 9);
    jitter[i] = 2 * random() - 1;
    size[i] = 0.46 + random() * 1.23;
  }

  function project() {
    const cosYaw = Math.cos(yaw),
      sinYaw = Math.sin(yaw);
    const cosPitch = Math.cos(pitch),
      sinPitch = Math.sin(pitch);
    for (let i = 0; i < vertexCount; i++) {
      const offset = i * 6;
      const x = vertices[offset],
        y = vertices[offset + 1],
        z = vertices[offset + 2];
      const rotatedZ = z * cosYaw - x * sinYaw;
      screenX[i] = width * 0.49 + scale * (x * cosYaw + z * sinYaw);
      screenY[i] = height * 0.49 - scale * (y * cosPitch - rotatedZ * sinPitch);
      depth[i] = rotatedZ * cosPitch + y * sinPitch;
      const nx = vertices[offset + 3],
        ny = vertices[offset + 4],
        nz = vertices[offset + 5];
      const normalZ = nz * cosYaw - nx * sinYaw;
      const vx = nx * cosYaw + nz * sinYaw;
      const vy = ny * cosPitch - normalZ * sinPitch;
      const vz = normalZ * cosPitch + ny * sinPitch;
      const key = -0.54 * vx + 0.65 * vy + 0.53 * vz;
      const rim = Math.pow(1 - clamp(vz), 3);
      const gloss = Math.pow(clamp(-0.31 * vx + 0.37 * vy + 0.875 * vz), 18);
      shade[i] = clamp(0.33 + key * 0.56 + rim * 0.12 + gloss * 0.12 + 0.055 * depth[i]);
    }
  }

  // The complete scan has about one CSS pixel per triangle. Cluster nearby
  // samples in object space for the wire view, preserving the connectivity
  // of the scan and picking actual scan points nearest each cluster mean.
  function simplify() {
    const groups = new Map();
    const cells = new Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) {
      const x = vertices[6 * i],
        y = vertices[6 * i + 1],
        z = vertices[6 * i + 2];
      const key = Math.round(17 * x) + 64 * Math.round(17 * y) + 4096 * Math.round(17 * z);
      let cell = groups.get(key);
      if (!cell) {
        cell = { x: 0, y: 0, z: 0, count: 0, best: Infinity, index: i };
        groups.set(key, cell);
      }
      cell.x += x;
      cell.y += y;
      cell.z += z;
      cell.count++;
      cells[i] = cell;
    }
    for (let i = 0; i < vertexCount; i++) {
      const cell = cells[i];
      const x = vertices[6 * i] - cell.x / cell.count;
      const y = vertices[6 * i + 1] - cell.y / cell.count;
      const z = vertices[6 * i + 2] - cell.z / cell.count;
      const d = x * x + y * y + z * z;
      if (d < cell.best) {
        cell.best = d;
        cell.index = i;
      }
    }
    const compact = [];
    for (let t = 0; t < faces.length; t += 3) {
      const a = cells[faces[t]].index,
        b = cells[faces[t + 1]].index,
        c = cells[faces[t + 2]].index;
      if (a !== b && b !== c && c !== a) compact.push(a, b, c);
    }
    return new Uint16Array(compact);
  }

  // Barycentric rasterization and a shared depth test for the two representations.
  function drawSurface() {
    distance.fill(-10);
    if (wireframe && !wireFaces) wireFaces = simplify();
    const triangles = wireframe ? wireFaces : faces;
    const halfStroke = 0.31 * resolution;
    for (let t = 0; t < triangles.length; t += 3) {
      const a = triangles[t],
        b = triangles[t + 1],
        c = triangles[t + 2];
      const ax = screenX[a],
        ay = screenY[a];
      const bx = screenX[b],
        by = screenY[b];
      const cx = screenX[c],
        cy = screenY[c];
      const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (Math.abs(det) < 0.0001) continue;
      const left = Math.max(0, Math.ceil(Math.min(ax, bx, cx)));
      const right = Math.min(width - 1, Math.floor(Math.max(ax, bx, cx)));
      const top = Math.max(0, Math.ceil(Math.min(ay, by, cy)));
      const bottom = Math.min(height - 1, Math.floor(Math.max(ay, by, cy)));
      const da = (by - cy) / det,
        db = (cy - ay) / det;
      // Projected triangle heights turn barycentric weights into exact
      // pixel distances. Fade subpixel facets instead of drawing dark clumps.
      const visible = wireframe && det < 0;
      const ha = visible ? -det / Math.hypot(by - cy, bx - cx) : 0;
      const hb = visible ? -det / Math.hypot(cy - ay, cx - ax) : 0;
      const hc = visible ? -det / Math.hypot(ay - by, ax - bx) : 0;
      const coverage = visible ? clamp(Math.min(ha, hb, hc) / (2.8 * resolution)) : 0;
      for (let y = top; y <= bottom; y++) {
        let wa = da * (left - cx) + ((cx - bx) * (y - cy)) / det;
        let wb = db * (left - cx) + ((ax - cx) * (y - cy)) / det;
        for (let x = left; x <= right; x++, wa += da, wb += db) {
          const wc = 1 - wa - wb;
          if (wa < 0 || wb < 0 || wc < 0) continue;
          const index = y * width + x;
          const z = depth[a] * wa + depth[b] * wb + depth[c] * wc;
          if (z <= distance[index]) continue;
          distance[index] = z;
          surface[index] = shade[a] * wa + shade[b] * wb + shade[c] * wc;
          if (wireframe) {
            const edge = Math.min(wa * ha, wb * hb, wc * hc);
            edges[index] = coverage * clamp(halfStroke + 0.5 - edge);
          }
        }
      }
    }
  }

  function paint() {
    queued = false;
    const dark = document.documentElement.dataset.theme === "dark";
    const pixel = frame.data;
    pixel.fill(0);
    const threshold = (0.5 - blend.valueAsNumber / 100) * 3.2;
    blend.style.setProperty("--position", blend.value + "%");
    const center = width * 0.49;
    for (let y = 0; y < height; y++) {
      const boundary = ((y - height / 2) / scale) * 0.24 + threshold;
      for (let x = 0; x < width; x++) {
        const k = y * width + x;
        if (distance[k] < -5) continue;
        const s = surface[k];
        const portion = clamp(0.5 + ((x - center) / scale - boundary) * 1.68);
        const fade = portion * portion * (3 - 2 * portion);
        const lavender = Math.sqrt(s);
        pixel[k * 4] = 61 + 178 * lavender + 11 * s;
        pixel[k * 4 + 1] = 29 + 201 * s + 12 * lavender;
        pixel[k * 4 + 2] = 111 + 144 * lavender;
        if (wireframe) {
          const ink = edges[k] * 0.64;
          pixel[k * 4] += (79 - pixel[k * 4]) * ink;
          pixel[k * 4 + 1] += (22 - pixel[k * 4 + 1]) * ink;
          pixel[k * 4 + 2] += (123 - pixel[k * 4 + 2]) * ink;
        }
        pixel[k * 4 + 3] = 255 * (1 - fade);
      }
    }
    ctx.putImageData(frame, 0, 0);
    const colors = dark ? ["#ed9dea", "#d090fb", "#fcd8fd", "#fa89da", "#a6abfe"] : ["#7219ac", "#9330b8", "#ab0e98", "#ce48ac", "#6751a8"];
    for (let i = 0; i < vertexCount; i++) {
      const x = screenX[i],
        y = screenY[i];
      if (x < 0 || x >= width - 1 || y < 0 || y >= height - 1) continue;
      const lateral = (x - center) / scale;
      const d = lateral - ((y - height / 2) / scale) * 0.24 - threshold;
      const alpha = clamp((d + 0.3) * 2.2);
      if (!alpha) continue;
      const nearest = distance[Math.round(y) * width + Math.round(x)];
      const occlusion = nearest - depth[i] > 0.05 ? 0.16 : 1;
      const spread = scatter[i] * scale * clamp(lateral + 0.3) * alpha;
      const px = x + spread * 0.78;
      const py = y + jitter[i] * spread * 0.75;
      const diameter = size[i] * resolution * (1.21 - 0.45 * shade[i]);
      const hue = clamp((lateral + 0.42) * 0.66 + 0.14 * jitter[i]);
      ctx.fillStyle = colors[Math.min(4, Math.floor(hue * 5))];
      ctx.globalAlpha = alpha * occlusion * (0.95 - shade[i] * 0.41) * (1 - scatter[i] * 0.48);
      ctx.fillRect(px, py, diameter, diameter);
    }
    ctx.globalAlpha = 1;
  }

  function render() {
    if (needsGeometry) {
      project();
      drawSurface();
      needsGeometry = false;
    }
    paint();
  }
  function requestRender(geometry = true) {
    if (geometry) needsGeometry = true;
    if (queued) return;
    queued = true;
    requestAnimationFrame(render);
  }
  function resize() {
    const box = canvas.getBoundingClientRect();
    resolution = Math.min(2.2, Math.max(1.5, devicePixelRatio));
    const nextWidth = Math.max(1, Math.round(box.width * resolution));
    const nextHeight = Math.max(1, Math.round(box.height * resolution));
    if (nextWidth === width && nextHeight === height) return;
    width = canvas.width = nextWidth;
    height = canvas.height = nextHeight;
    scale = Math.min(height * 0.448, width * 0.36);
    frame = ctx.createImageData(width, height);
    distance = new Float32Array(width * height);
    surface = new Float32Array(width * height);
    edges = new Float32Array(width * height);
    // Setting the backing dimensions clears the canvas. Repaint before compositing.
    needsGeometry = true;
    render();
  }
  let drag;
  function resetView() {
    drag = null;
    yaw = initialYaw;
    pitch = initialPitch;
    wireframe = false;
    wireButton.setAttribute("aria-pressed", "false");
    blend.value = initialBlend;
    requestRender();
  }
  wireButton.addEventListener("click", () => {
    wireframe = !wireframe;
    wireButton.setAttribute("aria-pressed", String(wireframe));
    if (wireframe && blend.valueAsNumber > 68) blend.value = initialBlend;
    requestRender();
  });
  canvas.addEventListener("dblclick", resetView);
  resetButton.addEventListener("click", resetView);
  canvas.addEventListener("pointerdown", (event) => {
    drag = [event.clientX, event.clientY, yaw, pitch];
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!drag) return;
    yaw = drag[2] + (event.clientX - drag[0]) * 0.012;
    pitch = Math.max(-0.6, Math.min(0.6, drag[3] + (event.clientY - drag[1]) * 0.008));
    requestRender();
  });
  canvas.addEventListener("lostpointercapture", () => {
    drag = null;
  });
  canvas.addEventListener("keydown", (event) => {
    switch (event.key) {
      case "ArrowLeft":
        yaw -= 0.15;
        break;
      case "ArrowRight":
        yaw += 0.15;
        break;
      case "ArrowUp":
        pitch = Math.max(-0.6, pitch - 0.1);
        break;
      case "ArrowDown":
        pitch = Math.min(0.6, pitch + 0.1);
        break;
      case "Home":
        resetView();
        break;
      default:
        return;
    }
    event.preventDefault();
    requestRender();
  });
  blend.addEventListener("input", () => requestRender(false));
  for (const endpoint of document.querySelectorAll("[data-blend]")) {
    endpoint.addEventListener("click", () => {
      blend.value = endpoint.dataset.blend;
      requestRender(false);
    });
  }
  document.querySelector(".appearance").addEventListener("click", () => requestRender(false));
  resize();
  new ResizeObserver(resize).observe(canvas);
  viewer.querySelector(".still").remove();
  return () => {
    wireFaces = null;
    needsGeometry = true;
    render();
  };
}

// Indexed triangle renderer. World coordinates are y-up, with the camera on +z.
// Using a CPU depth buffer keeps the design usable on devices without WebGL.
const sat = (x) => Math.min(1, Math.max(0, x));
function raster(mesh, frame, s, cx, cy, yaw, pitch) {
  const { v, f } = mesh,
    { w, h, zbuf, lit } = frame,
    day = lit.data;
  const p = frame.projected;
  const A = Math.cos(yaw),
    B = Math.sin(yaw),
    C = Math.cos(pitch),
    D = Math.sin(pitch);
  for (let i = 0; i < v.length; i += 7) {
    const rz = A * v[i + 2] - B * v[i],
      nz = A * v[i + 5] - B * v[i + 3];
    p[i] = cx + s * (A * v[i] + B * v[i + 2]);
    p[i + 1] = cy - s * (C * v[i + 1] - D * rz);
    p[i + 2] = C * rz + D * v[i + 1];
    const x = A * v[i + 3] + B * v[i + 5],
      y = C * v[i + 4] - D * nz,
      z = C * nz + D * v[i + 4];
    jade(p, i, x, y, z, v[i + 6]);
  }
  zbuf.fill(-10);
  for (let t = 0; t < f.length; t += 3) {
    const a = 7 * f[t],
      b = 7 * f[t + 1],
      c = 7 * f[t + 2];
    const x0 = p[a],
      x1 = p[b],
      x2 = p[c],
      y0 = p[a + 1],
      y1 = p[b + 1],
      y2 = p[c + 1];
    const det = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    if (Math.abs(det) < 0.000001) continue;
    const left = Math.max(0, Math.ceil(Math.min(x0, x1, x2))),
      right = Math.min(w - 1, Math.floor(Math.max(x0, x1, x2)));
    if (left > right) continue;
    const top = Math.max(0, Math.ceil(Math.min(y0, y1, y2))),
      bottom = Math.min(h - 1, Math.floor(Math.max(y0, y1, y2)));
    if (top > bottom) continue;
    const dx = (y1 - y2) / det,
      ex = (y2 - y0) / det,
      dy = (x2 - x1) / det,
      ey = (x0 - x2) / det;
    for (let y = top; y <= bottom; y++) {
      let u = dx * (left - x2) + dy * (y - y2),
        q = ex * (left - x2) + ey * (y - y2);
      for (let x = left; x <= right; x++, u += dx, q += ex) {
        const r = 1 - u - q;
        if (u < -0.00001 || q < -0.00001 || r < -0.00001) continue;
        const k = y * w + x,
          d = p[a + 2] * u + p[b + 2] * q + p[c + 2] * r;
        if (zbuf[k] >= d) continue;
        zbuf[k] = d;
        // The backdrop and jade are opaque. Keep Float32 rounding without a
        // separate full-resolution RGBA float buffer.
        const offset = k * 4;
        day[offset] = Math.fround(p[a + 3] * u + p[b + 3] * q + p[c + 3] * r);
        day[offset + 1] = Math.fround(p[a + 4] * u + p[b + 4] * q + p[c + 4] * r);
        day[offset + 2] = Math.fround(p[a + 5] * u + p[b + 5] * q + p[c + 5] * r);
      }
    }
  }
}
// Jade under a broad softbox with a narrow warm rim. The scan carries
// per-vertex ambient occlusion, so the recesses stay dark as it rotates.
function jade(p, i, x, y, z, ao) {
  const occ = 0.105 + 0.895 * ao,
    light = sat(0.38 * x + 0.78 * y + 0.49 * z),
    back = sat(0.78 * x + 0.5 * y - 0.4 * z);
  const edge = 1 - sat(z),
    rim = edge * edge * edge,
    spec = sat(-0.26 * x + 0.556 * y + 0.79 * z);
  const spec2 = spec * spec,
    spec8 = spec2 * spec2 * spec2 * spec2,
    glint = spec8 * spec8;
  const diff = (0.14 + 0.86 * light) * occ,
    illum = ao * (0.5 + 0.5 * y);
  const key = sat(0.67 * x + 0.59 * y + 0.45 * z),
    key2 = key * key,
    key4 = key2 * key2;
  const fill = sat(-0.92 * x + 0.26 * y + 0.28 * z),
    fill2 = fill * fill;
  const pale = glint * occ * (0.3 + glint * 0.65),
    warm = occ * (back * back * 1.15 + rim * 0.42 + key4 * key4 * key2 * 0.89);
  const cool = occ * (fill2 * fill2 * fill);
  p[i + 3] = 6 + diff * 49 + illum * 24 + 170 * pale + 217 * warm + cool * 58;
  p[i + 4] = 11 + diff * 108 + illum * 61 + 160 * pale + 148 * warm + cool * 96;
  p[i + 5] = 12 + diff * 96 + illum * 55 + 139 * pale + 66 * warm + cool * 102;
}

// A single warm, continuous studio sweep sits behind both exposures.
function studioSweep(w, h) {
  const bg = document.createElement("canvas");
  bg.width = w;
  bg.height = h;
  const c = bg.getContext("2d");
  c.scale(w, h);
  const spot = (x, y, sx, sy, angle, stops) => {
    c.save();
    c.translate(x, y);
    c.rotate(angle);
    c.scale(sx, sy);
    const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    for (const [t, color] of stops) g.addColorStop(t, color);
    c.fillStyle = g;
    c.fillRect(-1, -1, 2, 2);
    c.restore();
  };
  c.fillStyle = "#302b27";
  c.fillRect(0, 0, 1, 1);
  spot(0.65, 0.24, 0.85, 1.09, 0.2, [
    [0, "#f2d6a6"],
    [0.43, "#b19672"],
    [0.77, "#6a5741"],
    [1, "#302b2700"],
  ]);
  spot(0.63, 0.35, 0.29, 1.05, 0.5, [
    [0, "#fff2d78a"],
    [0.55, "#fff0d64f"],
    [1, "#ffeed400"],
  ]);
  spot(0.44, 0.92, 0.72, 0.16, 0, [
    [0, "#edd3a8"],
    [0.56, "#d1ae7999"],
    [1, "#b28e5300"],
  ]);
  spot(0.54, 0.94, 0.37, 0.076, 0.025, [
    [0, "#231908ec"],
    [0.45, "#34281ccc"],
    [1, "#23190800"],
  ]);
  spot(0.52, 0.923, 0.29, 0.029, 0.008, [
    [0, "#0d0906f5"],
    [0.64, "#100b07a8"],
    [1, "#100b0700"],
  ]);
  return c.getImageData(0, 0, w, h).data;
}
// Stable sensor grain at display resolution, independent of camera orientation.
function texture(canvas, displayWidth, displayHeight) {
  const w = Math.round(displayWidth * 1.35),
    h = Math.round(displayHeight * 1.35);
  if (!w || !h || (canvas.width === w && canvas.height === h)) return;
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext("2d"),
    image = c.createImageData(w, h),
    d = image.data;
  let seed = 192837;
  const noise = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) >>> 24) - 127.5;
  for (let i = 0; i < d.length; i += 4) {
    const v = 128 + 0.22 * (noise() + noise() + noise());
    d[i] = v + 0.09 * noise();
    d[i + 1] = v;
    d[i + 2] = v + 0.14 * noise();
    d[i + 3] = 255;
  }
  c.putImageData(image, 0, 0);
}
// Pad with the edge texels. A blur may sample beyond the frame but should
// never shrink the silhouette or introduce a transparent border.
function softCopy(src, dst) {
  const w = Math.ceil(src.width / 2),
    h = Math.ceil(src.height / 2);
  const bx = Math.round(w * 0.06),
    by = Math.round(h * 0.06);
  if (dst.width !== w + 2 * bx || dst.height !== h + 2 * by) {
    dst.width = w + 2 * bx;
    dst.height = h + 2 * by;
  }
  const c = dst.getContext("2d");
  c.drawImage(src, bx, by, w, h);
  c.drawImage(src, 0, 0, 1, src.height, 0, by, bx, h);
  c.drawImage(src, src.width - 1, 0, 1, src.height, w + bx, by, bx, h);
  c.drawImage(dst, 0, by, dst.width, 1, 0, 0, dst.width, by);
  c.drawImage(dst, 0, by + h - 1, dst.width, 1, 0, by + h, dst.width, by);
}
const darkResponse = Float32Array.from({ length: 256 }, (_, v) => 2 + 71 * Math.pow(v / 255, 1.68));
function exposeDark(day, night, k) {
  const r = darkResponse[day[k]],
    g = darkResponse[day[k + 1]],
    b = darkResponse[day[k + 2]];
  const neutral = 0.22 * (0.27 * r + 0.62 * g + 0.11 * b);
  night[k] = 0.8 * r + neutral;
  night[k + 1] = 0.76 * g + neutral;
  night[k + 2] = 0.68 * b + neutral;
}
let studio;
function drawDragon(mesh, canvas, raw, softLit, softDim, grain, yaw, pitch) {
  const w = canvas.width,
    h = canvas.height;
  if (!w || !h) return;
  // Fit the projected sculpture at oblique angles without cutting off its horns.
  const A = Math.cos(yaw),
    B = Math.sin(yaw),
    C = Math.cos(pitch),
    D = Math.sin(pitch);
  let xMax = 1,
    yMax = 0.74;
  const vertices = mesh.v;
  for (let i = 0; i < vertices.length; i += 7) {
    const x = vertices[i],
      y = vertices[i + 1],
      z = vertices[i + 2];
    xMax = Math.max(xMax, Math.abs(x * A + z * B));
    yMax = Math.max(yMax, Math.abs(y * C - (A * z - B * x) * D));
  }
  const scale = Math.min(h * 0.596, (w * 0.395) / xMax, (h * 0.446) / yMax);
  if (!studio || studio.w !== w || studio.h !== h || studio.projected.length !== vertices.length) {
    raw.width = w;
    raw.height = h;
    // Cache both exposures of the fixed background across camera rotations.
    const bg = studioSweep(w, h),
      darkBg = new Uint8ClampedArray(bg.length);
    for (let k = 0; k < bg.length; k += 4) {
      exposeDark(bg, darkBg, k);
      darkBg[k + 3] = 255;
    }
    studio = {
      w,
      h,
      bg,
      darkBg,
      lit: new ImageData(w, h),
      dim: new ImageData(w, h),
      zbuf: new Float32Array(w * h),
      projected: new Float32Array(vertices.length),
    };
  }
  const { lit, dim, bg, darkBg, zbuf } = studio,
    day = lit.data,
    night = dim.data;
  day.set(bg);
  night.set(darkBg);
  raster(mesh, studio, scale, w * 0.5, h * 0.502, yaw, pitch);
  for (let i = 0; i < zbuf.length; i++) {
    if (zbuf[i] > -10) exposeDark(day, night, i * 4);
  }
  canvas.getContext("2d").putImageData(lit, 0, 0);
  raw.getContext("2d").putImageData(dim, 0, 0);
  softCopy(canvas, softLit);
  softCopy(raw, softDim);
  texture(grain, canvas.clientWidth, canvas.clientHeight);
}

(() => {
  const $ = (s, el = document) => el.querySelector(s),
    list = (s, el = document) => Array.from(el.querySelectorAll(s));
  const pressed = (buttons, index) => buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(i === index)));
  const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
  const reduced = matchMedia("(prefers-reduced-motion:reduce)");
  const focus = $("#focus"),
    guide = $("#guide"),
    archive = $("#archive");
  const years = list(".years button");
  function pickYear(n) {
    pressed(years, n);
    list(".timeline li").forEach((el) => (el.hidden = n > 0 && el.dataset.year !== years[n].dataset.filter));
  }
  years.forEach((el, i) => (el.onclick = () => pickYear(i)));
  $(".archive-link").onclick = () => {
    pickYear(0);
    archive.showModal();
    archive.scrollTop = 0;
  };
  $(".help").onclick = () => guide.showModal();
  for (const d of list("dialog")) {
    $(".close", d).onclick = () => d.close();
    d.onclick = (e) => {
      const r = d.getBoundingClientRect();
      if (e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) d.close();
    };
  }
  const keys = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  function drag(el, start, move, stop) {
    let id;
    el.onpointerdown = (e) => {
      if (id != null || !e.isPrimary || e.button !== 0) return;
      id = e.pointerId;
      el.setPointerCapture(id);
      el.classList.add("active");
      start(e);
    };
    el.onpointermove = (e) => {
      if (id === e.pointerId) move(e);
    };
    el.onlostpointercapture = () => {
      id = null;
      el.classList.remove("active");
      stop?.();
    };
  }
  function fit(canvas, limit) {
    const ratio = Math.min(limit / canvas.clientWidth, Math.max(1.5, devicePixelRatio));
    const w = Math.round(canvas.clientWidth * ratio),
      h = Math.round(canvas.clientHeight * ratio);
    if (!w || !h || (canvas.width === w && canvas.height === h)) return false;
    canvas.width = w;
    canvas.height = h;
    return true;
  }
  // Each demo keeps its own elapsed time. A hidden card or background tab
  // resumes where it stopped, without fast-forwarding through missed frames.
  let autoplay = !reduced.matches;
  const demos = [];
  const inView = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const card = demos.find((d) => d.el === entry.target);
        if (card) card.visible = entry.isIntersecting && entry.intersectionRatio >= 0.12;
      }
      animate();
    },
    { threshold: [0, 0.12] }
  );
  function registerDemo(el, step, enabled = () => autoplay, onChange = null) {
    demos.push({ el, step, enabled, onChange, visible: false, active: false, previous: 0 });
    inView.observe(el);
  }
  let clockId = 0;
  function tick(now) {
    clockId = 0;
    for (const d of demos) {
      if (!d.active) continue;
      const dt = d.previous ? clamp(now - d.previous, 0, 100) : 0;
      d.previous = now;
      d.step(dt);
    }
    if (!clockId && demos.some((d) => d.active)) clockId = requestAnimationFrame(tick);
  }
  function animate() {
    const open = !document.hidden && !archive.open && !guide.open;
    for (const d of demos) {
      const active = open && d.visible && (!focus.open || focus.contains(d.el)) && d.enabled();
      if (active === d.active) continue;
      d.active = active;
      d.previous = 0;
      d.onChange?.(active);
    }
    if (demos.some((d) => d.active)) {
      if (!clockId) clockId = requestAnimationFrame(tick);
    } else {
      cancelAnimationFrame(clockId);
      clockId = 0;
    }
  }
  document.addEventListener("visibilitychange", animate);
  // Small posters can arrive alongside the hero. A card outside this
  // margin never starts its downloads. Direct input bypasses the queue.
  const startCards = Promise.race([heroReady, new Promise((resolve) => setTimeout(resolve, 3500))]);
  function stageCard(card, preview, activate) {
    let near = false,
      started = false,
      prepared = false,
      ready = false;
    const observer = new IntersectionObserver(
      ([entry]) => {
        near = entry.isIntersecting;
        check();
      },
      { rootMargin: "120px 0px" }
    );
    function check(event) {
      const urgent = event && event.type !== "visibilitychange";
      if (started || (!urgent && (!near || document.hidden))) return;
      if (!prepared) {
        prepared = true;
        preview();
      }
      if (!ready && !urgent) return;
      started = true;
      observer.disconnect();
      document.removeEventListener("visibilitychange", check);
      card.removeEventListener("focusin", check);
      card.removeEventListener("pointerdown", check, true);
      activate();
    }
    observer.observe($(".stage", card));
    card.addEventListener("focusin", check);
    card.addEventListener("pointerdown", check, true);
    document.addEventListener("visibilitychange", check);
    startCards.then(() => {
      ready = true;
      check();
    });
  }
  let dragonReady;
  // Upgrade the two already-visible photos after the visible 3D scan.
  // If the scan is offscreen, neither full photo has to wait for scrolling.
  async function upgradePhoto(name, apply) {
    await new Promise(requestAnimationFrame);
    if (dragonReady) await Promise.race([dragonReady, new Promise((resolve) => setTimeout(resolve, 3000))]);
    const original = imageAsset(name);
    try {
      await original.decode();
      apply(original.src);
    } catch {
      /* The smaller version remains visible on network failure. */
    }
  }
  function imageAsset(name) {
    const img = new Image();
    img.decoding = "async";
    img.src = "/assets/research/prism/" + name;
    return img;
  }
  // One physically rendered bench and 24 additive lighting passes. Projection
  // coordinates and lamp positions both come from the same 3D camera.
  const bench = {
    width: 1584,
    height: 1172,
    leds: [
      [0.4345109995619715, 0.20281444945570526],
      [0.408334136178833, 0.2001531359843306],
      [0.3848009086762943, 0.2120895852389995],
      [0.3653749601888171, 0.23719417408835192],
      [0.35113362422131184, 0.273308441116413],
      [0.3427634684077635, 0.3177937910316522],
      [0.3405850992620256, 0.36773883522528694],
      [0.34458931975338536, 0.42011470077093666],
      [0.3544716052150824, 0.4718844177888744],
      [0.3696578213502887, 0.5200825054197782],
      [0.3893198030375992, 0.5618852346921511],
      [0.4123844198604904, 0.5946922124391636],
      [0.437544047955348, 0.616236594024193],
      [0.46327977397087566, 0.6247340481875635],
      [0.4879104439842691, 0.6190686716213482],
      [0.5096794277126834, 0.5989971400952098],
      [0.5268850027151466, 0.5653326081478254],
      [0.5380486991018104, 0.5200531818589508],
      [0.5421003188089395, 0.46627562000102735],
      [0.5385436856325062, 0.40805239813509286],
      [0.5275610232793767, 0.34999138570749944],
      [0.5100223875794652, 0.29675123370850953],
      [0.4873897169313748, 0.252509985010509],
      [0.4615344939118201, 0.2205173063102936],
    ],
    sample: [0.15316975088513746, 0.5094163223243366],
    center: [0.46200774891818897, 0.4057141784644641],
    colors: [
      [117, 57, 255],
      [48, 91, 255],
      [29, 174, 255],
      [23, 235, 227],
      [93, 240, 97],
      [255, 208, 38],
      [255, 106, 23],
      [255, 40, 66],
    ],
  };
  const rig = $("#rig"),
    instrument = $(".instrument"),
    passes = $(".passes"),
    channels = $(".bands");
  const ctx = rig.getContext("2d");
  let quiet, atlas;
  const shapes = list(".surface"),
    lightTabs = list(".modes button"),
    meter = $(".reading-led");
  const stepLamp = $(".lightstep"),
    noteBench = $(".bench-note");
  const nLights = bench.leds.length,
    colors = bench.colors;
  const lampIndex = (i) => ((i % nLights) + nLights) % nLights;
  const speedMenu = $(".speed select"),
    rate = $(".rate"),
    labels = list(".leader");
  const lightHint = noteBench.textContent;
  let available = false,
    view = 0,
    mode = "overview",
    phase = 18,
    band = 2;
  let lightTime = 0,
    scanDelta = 0,
    speed = 1,
    manualSweep = false;
  let px = 0.61,
    py = 0.34;
  function litFrame() {
    if (!available || view) return;
    const playing = mode !== "overview";
    instrument.classList.toggle("is-lit", playing);
    meter.toggleAttribute("data-active", playing);
    if (!playing) {
      meter.textContent = "";
      return;
    }
    const t = phase,
      idx = lampIndex(Math.round(t));
    const fast = mode === "scan" && speed >= 4;
    const label = fast ? "24 LEDs" : "LED " + String(idx + 1).padStart(2, "0");
    if (meter.textContent !== label) {
      meter.style.setProperty("--emission", fast ? "conic-gradient(#68eece,#8553ff,#ff535e,#ffca70,#68eece)" : "rgb(" + colors[idx % 8] + ")");
      meter.textContent = label;
    }
    const w = rig.width,
      h = rig.height,
      sw = atlas.width / 4,
      sh = atlas.height / 6;
    ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(quiet, 0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";
    function add(i, strength) {
      if (strength <= 0) return;
      const j = lampIndex(i);
      ctx.globalAlpha = strength;
      ctx.drawImage(atlas, (j % 4) * sw + 0.5, Math.floor(j / 4) * sh + 0.5, sw - 1, sh - 1, 0, 0, w, h);
    }
    // At higher speeds integrate a short exposure trail instead of flashing
    // individual LEDs. Keep the projected illumination approximately constant.
    const start = Math.floor(t),
      f = t - start;
    if (fast) {
      const count = speed === 16 ? 6 : speed === 8 ? 4 : 2;
      const norm = 2 / (count * (count + 1));
      for (let n = -1; n < count; n++) {
        const a = n < 0 ? 0 : count - n,
          b = count - n - 1;
        add(start - n, ((1 - f) * a + f * b) * norm);
      }
    } else {
      const blend = speed === 2 && mode === "scan" ? f : clamp((f - 0.45) / 0.55, 0, 1);
      const eased = blend * blend * (3 - 2 * blend);
      add(start, 1 - eased);
      add(start + 1, eased);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }
  function showSpeed() {
    const automatic = speedMenu.value === "auto";
    const target = automatic
      ? lightTime < 7800
        ? 1
        : lightTime < 10900
          ? 2
          : lightTime < 13200
            ? 4
            : lightTime < 15200
              ? 8
              : 16
      : Number(speedMenu.value);
    if (speed !== target) {
      speed = target;
      rate.textContent = speed + "×";
    }
  }
  function showLabels() {
    // Leave an unobstructed interval during the fast part of a sweep.
    labels.forEach((label, i) => {
      const show = mode === "hold" || (mode === "overview" && !autoplay) || (lightTime >= i * 670 && lightTime < 8500 + i * 420);
      if (label.classList.contains("shown") !== show) label.classList.toggle("shown", show);
    });
  }
  function sweep(dt) {
    scanDelta += dt;
    if (scanDelta < 30) return;
    lightTime = (lightTime + scanDelta) % 18400;
    showSpeed();
    showLabels();
    if (mode === "overview" && lightTime > 1630) mode = "scan";
    if (mode === "scan") {
      phase = lampIndex(phase + (scanDelta * speed) / 255);
      litFrame();
    }
    scanDelta = 0;
  }
  registerDemo(
    instrument,
    sweep,
    () => available && !view && mode !== "hold" && (autoplay || manualSweep),
    (active) => {
      instrument.setAttribute("aria-pressed", String(active));
    }
  );
  function changeMode(next, lamp) {
    if (next !== "overview") loadLights();
    mode = next;
    manualSweep = next === "scan" && !autoplay;
    if (lamp !== undefined) {
      phase = lampIndex(Math.round(lamp));
      band = phase % 8;
    }
    showSpeed();
    showLabels();
    animate();
    litFrame();
  }
  speedMenu.onchange = () => {
    lightTime = 0;
    changeMode("scan");
  };
  function locate(e) {
    const r = instrument.getBoundingClientRect();
    const scale = Math.max(r.width / bench.width, r.height / bench.height);
    const w = bench.width * scale,
      h = bench.height * scale;
    const x = e.clientX - r.left - (r.width - w) * 0.5,
      y = e.clientY - r.top - (r.height - h) * 0.69;
    let picked = -1,
      near = Math.max(10, w * 0.028);
    bench.leds.forEach(([u, v], i) => {
      const d = Math.hypot(x - u * w, y - v * h);
      if (d < near) {
        picked = i;
        near = d;
      }
    });
    return picked;
  }
  // Passing over an emitter should never stop the sweep. Only clicks lock it.
  instrument.onpointermove = (e) => {
    if (e.pointerType === "mouse") instrument.classList.toggle("targeting", locate(e) >= 0);
  };
  instrument.onpointerleave = () => {
    instrument.classList.remove("targeting");
  };
  instrument.onclick = (e) => {
    const source = e.detail ? locate(e) : -1;
    if (source >= 0) {
      changeMode("hold", source);
      return;
    }
    if (instrument.getAttribute("aria-pressed") === "true") changeMode("hold", phase);
    else changeMode("scan");
  };
  instrument.onkeydown = (e) => {
    if (e.key === "Home") {
      e.preventDefault();
      lightTime = 0;
      changeMode("overview");
      return;
    }
    const d = keys[e.key];
    if (d) {
      e.preventDefault();
      changeMode("hold", phase + d[0] - d[1]);
    }
  };
  stepLamp.onclick = () => {
    changeMode("hold", phase + 1);
    if (view) makePasses();
  };

  // All three illustrations use the same unit sphere and coordinate system.
  // Display colours and reflectances are illustrative, not measured spectra.
  function linkedSphere(canvas, kind, size) {
    const c = canvas.getContext("2d");
    if (canvas.width !== size) {
      canvas.width = size;
      canvas.height = size;
    }
    const image = c.createImageData(size, size),
      d = image.data;
    const theta = (phase * Math.PI) / 12,
      prev = theta - Math.PI / 12;
    const sx = Math.sin(theta),
      sy = Math.cos(theta),
      ax = Math.sin(prev),
      ay = Math.cos(prev);
    const color = colors[band];
    const flux = (v) => 0.049 + Math.max(0, v);
    const response = [0.66, 0.72, 0.76, 0.8, 0.83, 0.84, 0.86, 0.86][band];
    for (let j = 0; j < size; j++)
      for (let i = 0; i < size; i++) {
        const x = (i + 0.5 - size / 2) / (0.456 * size),
          y = (size / 2 - j - 0.5) / (0.456 * size);
        const r = x * x + y * y;
        if (r >= 1) continue;
        const z = Math.sqrt(1 - r),
          u = (j * size + i) * 4;
        const noise = (Math.imul((u >> 2) ^ Math.imul(j, 2503), 1597334677) >>> 0) / 4294967296;
        if (kind === 0) {
          const a = flux(0.417 * (x * sx + y * sy) + 0.909 * z),
            b = flux(0.417 * (x * ax + y * ay) + 0.909 * z);
          const delta = Math.log(a / b);
          const t = Math.min(1, Math.abs(delta) * 5.2);
          const m = noise < 0.05 + 0.94 * t ? 0.5 + 0.5 * t : 0.045;
          d[u] = 8 + (delta > 0 ? 246 : 54) * m;
          d[u + 1] = 12 + (delta > 0 ? 91 : 168) * m;
          d[u + 2] = 19 + (delta > 0 ? 47 : 230) * m;
        } else if (kind === 1) {
          d[u] = 127.5 * (1 + x);
          d[u + 1] = 127.5 * (1 + y);
          d[u + 2] = 127.5 * (1 + z);
        } else {
          const value = response * (0.98 + 0.02 * noise);
          for (let k = 0; k < 3; k++) d[u + k] = color[k] * value + 16;
        }
        d[u + 3] = 255 * clamp((1 - r) * size * 0.245, 0, 1);
      }
    c.putImageData(image, 0, 0);
  }
  function point(x, y) {
    const dx = x - 0.5,
      dy = y - 0.5,
      k = Math.max(1, Math.hypot(dx, dy) / 0.425);
    px = 0.5 + dx / k;
    py = 0.5 + dy / k;
    passes.style.setProperty("--cx", px * 100 + "%");
    passes.style.setProperty("--cy", py * 100 + "%");
  }
  function makePasses() {
    if (!view) {
      const w = Math.min(bench.width, Math.round(instrument.clientWidth * Math.max(1.65, devicePixelRatio)));
      if (w && rig.width !== w) {
        rig.width = w;
        rig.height = Math.round((w * bench.height) / bench.width);
      }
      litFrame();
      return;
    }
    const size = $(".optics .stage").clientWidth > 520 ? 448 : 256;
    shapes.forEach((el, i) => linkedSphere($("canvas", el), i, size));
    pressed(list("button", channels), band);
    meter.textContent = "";
    meter.removeAttribute("data-active");
    point(px, py);
  }
  lightTabs.forEach(
    (btn, i) =>
      (btn.onclick = () => {
        if (i && view === 0) {
          phase = lampIndex(Math.round(phase));
          band = phase % 8;
        }
        view = i;
        passes.hidden = !view;
        instrument.hidden = !!view;
        $(".speed").hidden = !!view;
        noteBench.textContent = i ? "Trace a point across three simulated views. Reflectance is shown in false color." : lightHint;
        pressed(lightTabs, i);
        lightTime = 0;
        changeMode("overview");
        makePasses();
      })
  );
  shapes.forEach((el) => {
    const move = (e) => {
      const box = $("canvas", el).getBoundingClientRect();
      point((e.clientX - box.x) / box.width, (e.clientY - box.y) / box.height);
    };
    el.onpointermove = move;
    el.onpointerdown = move;
    el.onkeydown = (e) => {
      const d = keys[e.key];
      if (d) {
        e.preventDefault();
        point(px + d[0] * 0.04, py + d[1] * 0.04);
      }
    };
  });
  colors.forEach((color, i) => {
    const btn = document.createElement("button");
    btn.style.setProperty("--color", "rgb(" + color + ")");
    btn.title = "Band " + (i + 1);
    btn.setAttribute("aria-label", btn.title);
    channels.appendChild(btn);
    btn.onclick = () => {
      band = i;
      phase = Math.floor(phase / 8) * 8 + i;
      makePasses();
    };
  });
  showLabels();
  makePasses();
  new ResizeObserver(makePasses).observe($(".optics .stage"));
  function loadLights() {
    if (atlas) return;
    quiet = imageAsset("idle.webp");
    atlas = imageAsset("lightmaps.webp");
    Promise.all([quiet.decode(), atlas.decode()])
      .then(() => {
        available = true;
        makePasses();
        animate();
      })
      .catch(() => {
        instrument.disabled = true;
        stepLamp.hidden = speedMenu.disabled = true;
        noteBench.textContent = "Rendering of the 24-LED illumination cycle.";
      });
  }
  const overview = $(".cycle");
  stageCard(
    $(".optics"),
    () => {
      overview.src = overview.dataset.src;
    },
    () => {
      if (autoplay || manualSweep) loadLights();
      upgradePhoto("cycle.webp", (src) => {
        overview.src = src;
      });
    }
  );

  // One camera, independent screen-space masks. A split never changes the pose.
  let mesh, stillDragon;
  const object = $(".object"),
    orbit = $(".orbit");
  const statue = $("#statue"),
    capture = $("#capture"),
    presets = list(".presets button");
  const softLit = $("#soft-lit"),
    softDim = $("#soft-dim"),
    grain = $("#grain");
  const seamX = $(".seam-x"),
    seamY = $(".seam-y"),
    joint = $(".joint");
  const cues = list(".axis-cues span");
  const initial = { x: 45, y: 55 };
  let split = { ...initial },
    preset = 1;
  let yaw = 0.035,
    pitch = 0.02,
    origin,
    scheduled = false,
    interacting = false;
  function bounds() {
    // Keep both sweeps independent. Extend the ramps at the edges so the
    // end stops yield pure captures even though the light falls diagonally.
    const { x, y } = preset === 0 ? { x: 100, y: 0 } : preset === 2 ? { x: 0, y: 100 } : split;
    const w = orbit.clientWidth,
      h = orbit.clientHeight,
      u = (x * w) / 100,
      v = (y * h) / 100;
    const dx = Math.round(x),
      dy = Math.round(y);
    object.style.setProperty("--cut", x + "%");
    object.style.setProperty("--horizon", y + "%");
    object.style.setProperty("--dragon-focus", x + 12 * (x / 50 - 1) ** 5 + "%");
    object.style.setProperty("--dragon-light", y + 22 * (y / 50 - 1) ** 5 + "%");
    seamX.classList.toggle("at-edge", Math.min(u, w - u) < 10);
    seamY.classList.toggle("at-edge", Math.min(v, h - v) < 10);
    seamX.setAttribute("aria-valuenow", dx);
    seamX.setAttribute("aria-valuetext", dx + "% from the left. Blur on the left, sharp on the right.");
    seamY.setAttribute("aria-valuenow", 100 - dy);
    seamY.setAttribute("aria-valuetext", dy + "% from the top. Bright above, dark below.");
    const big = w > 480,
      corner = !focus.contains(object) && w - u < 54 && v < 48;
    // Keep the floating hints away from the reticle and expand button.
    const nearEdge = Math.min(v, h - v) < (big ? 19 : 13);
    const narrow = Math.min(u, w - u) < (big ? 41 : 30);
    cues[0].hidden = nearEdge || u < (big ? 98 : 78);
    cues[1].hidden = nearEdge || w - u < (big ? 106 : 82) || (!focus.contains(object) && v < 52);
    cues[2].hidden = narrow || v < (big ? 74 : 53) || (!focus.contains(object) && w - u < 70);
    cues[3].hidden = narrow || h - v < (big ? 74 : 53);
    joint.classList.toggle("near-expand", corner);
  }
  function paintDragon(rotating = false) {
    scheduled = false;
    if (!mesh) {
      if (stillDragon && fit(statue, stillDragon.width)) {
        const w = statue.width,
          h = statue.height;
        const c = statue.getContext("2d");
        c.drawImage(stillDragon, 0, 0, w, h);
        const image = c.getImageData(0, 0, w, h);
        for (let i = 0; i < image.data.length; i += 4) exposeDark(image.data, image.data, i);
        capture.width = w;
        capture.height = h;
        capture.getContext("2d").putImageData(image, 0, 0);
        softCopy(statue, softLit);
        softCopy(capture, softDim);
        texture(grain, statue.clientWidth, statue.clientHeight);
        object.style.setProperty("--blur", (0.013 * orbit.clientHeight).toFixed(2) + "px");
      }
      bounds();
      return;
    }
    const resized = fit(statue, interacting ? 620 : rotating ? 710 : 1440);
    drawDragon(mesh, statue, capture, softLit, softDim, grain, yaw, pitch);
    if (!rotating || resized) {
      object.style.setProperty("--blur", (0.013 * orbit.clientHeight).toFixed(2) + "px");
      bounds();
    }
  }
  function update() {
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(() => paintDragon());
    }
  }
  function showPreset(index) {
    object.classList.toggle("changing", !reduced.matches);
    preset = index;
    pressed(presets, index);
    object.toggleAttribute("data-solo", index !== 1);
    bounds();
  }
  // Only preset changes ease. Pointer and keyboard controls must track immediately.
  object.addEventListener("pointerdown", () => object.classList.remove("changing"), true);
  object.addEventListener("keydown", () => object.classList.remove("changing"), true);
  function reset() {
    yaw = 0.035;
    pitch = 0.02;
    split = { ...initial };
    showPreset(1);
    update();
  }
  drag(
    orbit,
    (e) => {
      interacting = true;
      origin = [e.clientX, e.clientY, yaw, pitch];
    },
    (e) => {
      const step = 4.75 / orbit.clientWidth;
      yaw = origin[2] + step * (e.clientX - origin[0]);
      pitch = clamp(origin[3] + (e.clientY - origin[1]) * step, -1.35, 1.35);
      update();
    },
    () => {
      interacting = false;
      update();
    }
  );
  orbit.onkeydown = (e) => {
    const d = keys[e.key];
    if (d) {
      e.preventDefault();
      yaw += 0.14 * d[0];
      pitch = clamp(pitch + 0.13 * d[1], -1.35, 1.35);
      update();
    }
    if (e.key === "Home") {
      e.preventDefault();
      reset();
    }
  };
  $(".reset").onclick = orbit.ondblclick = reset;
  presets.forEach((button, i) => {
    const select = () => {
      if (i === 1 && (preset === 1 || [split.x, split.y].some((v) => v === 0 || v === 100))) split = { ...initial };
      showPreset(i);
    };
    button.onclick = select;
    // A fast tap immediately after orbiting can lose the browser's synthetic click.
    // Only consume a stationary tap released inside the same button.
    let down;
    button.addEventListener(
      "touchstart",
      (e) => {
        down = e.touches.length === 1 ? e.touches[0] : null;
      },
      { passive: true }
    );
    button.addEventListener(
      "touchend",
      (e) => {
        const t = e.changedTouches[0],
          start = down;
        down = null;
        if (!start || !e.cancelable || e.touches.length || Math.hypot(t.clientX - start.clientX, t.clientY - start.clientY) > 10) return;
        if (!button.contains(document.elementFromPoint(t.clientX, t.clientY))) return;
        e.preventDefault();
        select();
      },
      { passive: false }
    );
  });
  // Use deltas so grabbing the wide touch targets never snaps the cross to the pointer.
  for (const handle of [seamX, seamY, joint]) {
    let start;
    drag(
      handle,
      (e) => {
        start = { ...split, left: e.clientX, top: e.clientY, w: orbit.clientWidth, h: orbit.clientHeight };
      },
      (e) => {
        if (handle !== seamY) split.x = clamp(start.x + (100 * (e.clientX - start.left)) / start.w, 0, 100);
        if (handle !== seamX) split.y = clamp(start.y + (100 * (e.clientY - start.top)) / start.h, 0, 100);
        bounds();
      }
    );
    handle.ondblclick = () => {
      split = { ...initial };
      bounds();
    };
  }
  for (const [handle, axis] of [
    [seamX, "x"],
    [seamY, "y"],
  ]) {
    handle.onkeydown = (e) => {
      const d = keys[e.key],
        horizontal = axis === "x";
      if (d) split[axis] = clamp(split[axis] + (horizontal ? d[0] - d[1] : d[1] - d[0]) * (e.shiftKey ? 10 : 2), 0, 100);
      else if (e.key === "Home" || e.key === "End") split[axis] = (e.key === "Home") === horizontal ? 0 : 100;
      else return;
      e.preventDefault();
      bounds();
    };
  }
  new ResizeObserver(update).observe(orbit);
  paintDragon();

  // Never orbit underneath a drag, including a comparison-divider drag.
  let resumeAfter = 0,
    rotationTime = 0;
  function restDragon(e) {
    if (e.target.closest(".expand,.playback")) return;
    resumeAfter = performance.now() + 3600;
    rotationTime = 0;
  }
  object.addEventListener("pointerdown", restDragon, true);
  object.addEventListener("lostpointercapture", restDragon, true);
  object.addEventListener("keydown", restDragon, true);
  object.addEventListener("click", restDragon, true);
  registerDemo(
    orbit,
    (dt) => {
      const elapsed = performance.now() - resumeAfter;
      if (elapsed < 0 || interacting || object.querySelector(".active") || scheduled) return;
      rotationTime += dt;
      if (rotationTime < 38) return;
      yaw -= rotationTime * ((2 * Math.PI) / 48000) * Math.min(1, elapsed / 850);
      rotationTime = 0;
      paintDragon(true);
    },
    () => autoplay && !!mesh
  );
  stageCard(
    object,
    () => {
      const image = imageAsset("dragon-poster.webp");
      image
        .decode()
        .then(() => {
          if (mesh) return;
          stillDragon = image;
          paintDragon();
          orbit.dataset.poster = "ready";
        })
        .catch(() => {
          /* the interactive mesh renders independently */
        });
    },
    () => {
      dragonReady = loadMesh("dragon-v2.bin", 7, orbit, ({ v, f }) => {
        stillDragon = null;
        mesh = { v, f };
        paintDragon();
        animate();
        return () => paintDragon();
      }).catch((error) => modelError(orbit, error));
    }
  );

  // Scripted decision examples. The text and scores are editorial illustrations, with no API calls.
  const shots = list(".photos .shot"),
    briefs = list(".briefs button"),
    note = $(".reply"),
    ask = $(".ask");
  const review = document.createElement("div"),
    description = $(".curator").closest("article").querySelector(":scope>p");
  review.className = "review";
  description.replaceWith(review);
  review.append(description, note);
  $(".byline").prepend($(".avatar", ask).cloneNode(true));
  const data = [
    [
      [7.6, "The skyline sets the scene. I’d leave more sky for the masthead.", "Crowded skyline"],
      [9.1, "I’d pick the umbrella. The orange pops, and the pavement leaves room for a title.", "Room for a title"],
      [6.8, "The hand feels intimate. The window frame leaves little room for a headline.", "Tight framing"],
    ],
    [
      [9.3, "I’d open with the ferry. It places us in the harbour and hints at a journey.", "Sets the scene"],
      [8.0, "The umbrella introduces a character. I’d show the harbour first to set the scene.", "A lone figure"],
      [8.5, "That hand puts us on board. I’d cut to it just after the wide harbour shot.", "An intimate detail"],
    ],
  ];
  let brief = 0,
    selected = -1,
    current = -1,
    choosing = false,
    job;
  const reply = $(".transcript"),
    score = $(".score");
  function respond(index, auto = false, instant = false) {
    if (index === current && !instant && auto === choosing && index >= 0 && note.dataset.brief === String(brief)) {
      pressed(shots, selected);
      return;
    }
    clearTimeout(job);
    current = index;
    choosing = auto;
    note.dataset.brief = brief;
    pressed(shots, selected);
    shots.forEach((b, i) => b.classList.toggle("chosen", index === i));
    note.hidden = index < 0;
    note.classList.remove("typing", "reading");
    if (index < 0) return;
    const [rating, text] = data[brief][index];
    $(".intent").textContent = auto
      ? brief
        ? "Which photo should open my story?"
        : "Which photo would you put on the cover?"
      : brief
        ? "Would this work as an opening shot?"
        : "How well does this work as a cover?";
    score.innerHTML = rating.toFixed(1) + "<small> / 10</small>";
    if (instant || reduced.matches) {
      reply.textContent = text;
      return;
    }
    note.classList.add("reading");
    reply.textContent = auto ? "Comparing three photos…" : brief ? "Checking the opening shot…" : "Checking space for the title…";
    function stream(n) {
      note.classList.remove("reading");
      note.classList.toggle("typing", n < text.length);
      reply.textContent = text.slice(0, n);
      if (n < text.length) job = setTimeout(() => stream(n + 2), 20);
    }
    job = setTimeout(() => stream(2), auto ? 515 : 345);
  }
  function chooseBest() {
    selected = brief ? 0 : 1;
    respond(selected, true);
  }
  function clear() {
    selected = -1;
    respond(-1);
  }

  // Compare two photos for each brief. Idle examples stay inside the photo
  // area, leaving the research text and the live region for the reader.
  const curator = $(".curator"),
    photos = $(".photos");
  stageCard(
    curator,
    () => {
      photos.style.setProperty("--harbour", 'url("/assets/research/prism/harbour-small.webp")');
    },
    () => {
      upgradePhoto("harbour.webp", (src) => {
        photos.style.setProperty("--harbour", 'url("' + src + '")');
      });
    }
  );
  const verdict = $(".verdict span"),
    verdictScore = $(".verdict strong");
  const sequence = [
    [0, 0],
    [0, 1],
    [1, 2],
    [1, 0],
  ];
  let reelTime = 0,
    example = -1,
    restartAt = 0,
    readingPhotos = false;
  function endExample() {
    if (example < 0) return;
    example = -1;
    ask.classList.remove("evaluating", "rated");
    shots.forEach((b) => b.classList.remove("chosen"));
  }
  function takeOver() {
    endExample();
    reelTime = 0;
    restartAt = performance.now() + 4700;
  }
  curator.addEventListener("pointerenter", (e) => {
    if (e.pointerType === "mouse") {
      readingPhotos = true;
      takeOver();
    }
  });
  curator.addEventListener("pointerleave", (e) => {
    if (e.pointerType === "mouse") {
      readingPhotos = false;
      takeOver();
    }
  });
  curator.addEventListener("focusin", takeOver);
  curator.addEventListener("pointerdown", takeOver, true);
  curator.addEventListener("keydown", takeOver, true);
  registerDemo(photos, (dt) => {
    if (readingPhotos || selected >= 0 || current >= 0 || performance.now() < restartAt || focus.open || curator.querySelector(":focus-visible"))
      return;
    reelTime = (reelTime + dt) % 20700;
    const time = reelTime - 1450;
    const i = Math.floor(time / 4500);
    if (i < 0 || i >= sequence.length) {
      endExample();
      return;
    }
    if (example !== i) {
      example = i;
      const [goal, pick] = sequence[i];
      brief = goal;
      pressed(briefs, brief);
      shots.forEach((shot, n) => shot.classList.toggle("chosen", n === pick));
      ask.classList.remove("rated");
      ask.classList.add("evaluating");
      verdict.textContent = brief ? "Reading the scene…" : "Checking the layout…";
      verdictScore.textContent = "";
    }
    if (time % 4500 > 800 && ask.classList.contains("evaluating")) {
      const [rating, , reason] = data[brief][sequence[i][1]];
      verdict.textContent = reason;
      verdictScore.textContent = rating.toFixed(1);
      ask.classList.replace("evaluating", "rated");
    }
  });
  shots.forEach((b, i) => {
    b.onpointerenter = (e) => {
      if (e.pointerType === "mouse" && selected < 0) respond(i);
    };
    b.onfocus = () => {
      if (selected < 0 && b.matches(":focus-visible")) respond(i);
    };
    b.onclick = () => {
      if (selected === i) clear();
      else {
        selected = i;
        respond(i);
      }
    };
    b.onkeydown = (e) => {
      if (e.key === "Escape" && !focus.open) clear();
    };
  });
  $(".photos").onpointerleave = () => {
    if (selected < 0) respond(-1);
  };
  $(".photos").onfocusout = (e) => {
    if (selected < 0 && !e.currentTarget.contains(e.relatedTarget)) respond(-1);
  };
  $(".clear").onclick = clear;
  ask.onclick = chooseBest;
  briefs.forEach(
    (b, i) =>
      (b.onclick = () => {
        brief = i;
        pressed(briefs, i);
        if (choosing || selected < 0) chooseBest();
        else respond(selected);
      })
  );

  let last;
  list(".expand").forEach((button, i) => {
    const sample = button.closest(".piece"),
      holder = sample.parentElement;
    button.onclick = () => {
      last = { button, holder, sample, i };
      $("#focus-name").textContent = ["EventSpecPS", "Capture and reconstruction", "Aesthetic Agent"][i];
      $(".slot").appendChild(sample);
      focus.showModal();
      if (i === 2) {
        sample.appendChild(note);
        if (selected < 0) chooseBest();
      }
      if (i === 0) {
        lightTime = 0;
        showLabels();
        makePasses();
      }
      if (i === 1) update();
      animate();
      focus.scrollTop = 0;
    };
  });
  focus.onclose = () => {
    review.appendChild(note);
    last.holder.appendChild(last.sample);
    last.button.focus({ preventScroll: true });
    if (last.i === 0) makePasses();
    animate();
    update();
  };
  for (const dialog of [archive, guide]) {
    dialog.addEventListener("close", animate);
    dialog.addEventListener("toggle", animate);
  }
  // One pause control for the gallery, also available in the dragon detail.
  const playback = $(".playback"),
    detailPlay = playback.cloneNode(true);
  $(".object .reset").before(detailPlay);
  function setAutoplay(on) {
    autoplay = on;
    if (on && overview.hasAttribute("src")) loadLights();
    manualSweep = false;
    const label = on ? "Pause" : "Play";
    for (const button of [playback, detailPlay]) {
      button.classList.toggle("paused", !on);
      button.title = label + " demos";
      button.setAttribute("aria-label", button.title);
      $("span", button).textContent = label;
    }
    if (!on) update();
    animate();
  }
  playback.onclick = detailPlay.onclick = () => setAutoplay(!autoplay);
  reduced.addEventListener("change", () => setAutoplay(!reduced.matches));
  setAutoplay(autoplay);
})();
