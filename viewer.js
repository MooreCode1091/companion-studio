import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { createLighting, presets } from './lighting.js';

const $ = (id) => document.getElementById(id);
const viewport = $('viewport');
const sampleUrl = new URL('./assets/CesiumMan.glb', import.meta.url);
const tell = (message) => { $('status').textContent = message; };

function disposeModel(root) {
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  const skeletons = new Set();
  root.traverse((node) => {
    if (node.geometry) geometries.add(node.geometry);
    if (node.skeleton) skeletons.add(node.skeleton);
    if (!node.material) return;
    for (const material of [node.material].flat()) {
      materials.add(material);
      for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
    }
  });
  const bitmaps = new Set();
  for (const texture of textures) {
    const data = texture.source.data;
    if (typeof data?.close === 'function') bitmaps.add(data);
    texture.dispose();
  }
  for (const bitmap of bitmaps) bitmap.close();
  for (const material of materials) material.dispose();
  for (const geometry of geometries) geometry.dispose();
  for (const skeleton of skeletons) skeleton.dispose();
}

function start() {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'default' });
  } catch {
    tell('WebGL 2 is unavailable. Try opening Companion Studio in an updated Safari or Chrome browser.');
    return;
  }
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-label', 'Interactive character preview');
  canvas.setAttribute('role', 'img');
  viewport.append(canvas);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, 0.01, 50);
  camera.position.set(0, 1.45, 4.5);
  const orbit = new OrbitControls(camera, canvas);
  orbit.enableDamping = true;
  orbit.target.set(0, 1, 0);
  orbit.minPolarAngle = 0.04;
  orbit.maxPolarAngle = Math.PI * 0.52;
  orbit.update();

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(120, 120), new THREE.ShadowMaterial({ opacity: 0.45, depthWrite: false }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.004;
  floor.receiveShadow = true;
  scene.add(floor);
  const lights = createLighting(scene, renderer, floor);
  const draco = new DRACOLoader().setDecoderPath(new URL('./vendor/three/addons/libs/draco/gltf/', import.meta.url).href).setWorkerLimit(2);
  const ktx = new KTX2Loader().setTranscoderPath(new URL('./vendor/three/addons/libs/basis/', import.meta.url).href).setWorkerLimit(2).detectSupport(renderer);
  const toneMaps = { agx: THREE.AgXToneMapping, aces: THREE.ACESFilmicToneMapping, neutral: THREE.NeutralToneMapping, linear: THREE.LinearToneMapping };
  const resources = ['env', 'key', 'azimuth', 'elevation', 'shadow'];
  const mobile = matchMedia('(pointer: coarse)');
  let model, mixer, action, animations = [];
  let bounds, revision = 0, playing = false, contextLost = false;
  let view = 'body', extent = { center: 1, span: 2 };
  let ratio, autoCap = mobile.matches ? 1.15 : 1.5;
  let frameId, lastFrame, windowStart, frames = 0, slowWindows = 0;

  function updateLighting() {
    const options = Object.fromEntries(resources.map((id) => [id, Number($(id).value)]));
    for (const id of resources) {
      const angle = id === 'azimuth' || id === 'elevation';
      $(id + '-value').value = angle ? options[id] + '°' : options[id].toFixed(2);
    }
    lights.apply($('preset').value, options, extent);
    renderer.shadowMap.needsUpdate = true;
  }

  function updateImage() {
    renderer.toneMapping = toneMaps[$('tone').value];
    const stops = Number($('exposure').value);
    renderer.toneMappingExposure = 2 ** stops;
    $('exposure-value').value = `${stops > 0 ? '+' : ''}${stops.toFixed(1)} EV`;
    viewport.style.background = $('background').value;
  }

  function activatePreset() {
    const preset = presets[$('preset').value];
    for (const id of resources) $(id).value = preset[id];
    updateLighting();
  }

  function setCamera(next) {
    if (!bounds) return;
    view = next;
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());
    const t = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const portrait = view === 'face';
    const height = portrait ? Math.max(size.y * 0.24, size.x * 0.22) : size.y;
    const width = portrait ? Math.max(height * 0.78, size.x * 0.29) : size.x;
    const depth = portrait ? size.z * 0.44 : size.z * 0.5;
    const distance = Math.max(height / t, width / (t * camera.aspect)) * 0.57 + depth;
    if (portrait) center.y = bounds.max.y - height * 0.55;
    orbit.reset();
    orbit.target.copy(center);
    camera.position.copy(center).add(new THREE.Vector3(0, portrait ? distance * 0.025 : distance * 0.08, distance));
    orbit.minDistance = extent.span * 0.1;
    orbit.maxDistance = extent.span * 12;
    orbit.update();
    for (const option of ['body', 'face']) $(option).setAttribute('aria-pressed', String(option === view));
  }

  function resize() {
    const w = viewport.clientWidth, h = viewport.clientHeight;
    if (!w || !h) return;
    const quality = $('quality').value;
    const cap = quality === 'high' ? 2 : quality === 'mobile' ? 0.8 : autoCap;
    const nextRatio = Math.min(window.devicePixelRatio || 1, cap, Math.sqrt(3200000 / (w * h)));
    if (nextRatio !== ratio) renderer.setPixelRatio(ratio = nextRatio);
    renderer.setSize(w, h, false);
    const aspect = w / h;
    const reframing = Math.abs(camera.aspect - aspect) > 0.15;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    if (reframing) setCamera(view);
    const buffer = renderer.getDrawingBufferSize(new THREE.Vector2());
    $('resolution').value = `${buffer.x} × ${buffer.y}`;
    lights.setShadowResolution(quality === 'high' ? 2048 : quality === 'mobile' || mobile.matches || autoCap <= 0.9 ? 768 : 1024);
    renderer.shadowMap.needsUpdate = true;
  }

  function synchronizeAnimation() {
    $('animate').disabled = !animations.length;
    $('animate').textContent = playing ? 'Pause animation' : 'Play animation';
    $('animate').setAttribute('aria-pressed', String(playing));
  }

  function chooseAnimation() {
    action?.stop();
    action = mixer?.clipAction(animations[Number($('clip').value)]);
    if (action && playing) action.play();
  }

  function useModel(gltf, name) {
    const content = gltf.scene;
    content.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(content, true);
    const size = box.getSize(new THREE.Vector3());
    const max = Math.max(size.x, size.y, size.z);
    if (box.isEmpty() || !Number.isFinite(max) || max <= 0) {
      disposeModel(content);
      throw new Error('No renderable geometry');
    }
    mixer?.stopAllAction();
    if (model) {
      mixer?.uncacheRoot(model.children[0]);
      scene.remove(model);
      disposeModel(model);
    }
    model = new THREE.Group();
    model.add(content);
    const scale = 2 / max;
    const center = box.getCenter(new THREE.Vector3());
    model.scale.setScalar(scale);
    model.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    content.traverse((node) => {
      if (!node.isMesh) return;
      node.castShadow = true;
      node.receiveShadow = true;
    });
    scene.add(model);
    bounds = box.clone();
    bounds.min.multiplyScalar(scale).add(model.position);
    bounds.max.multiplyScalar(scale).add(model.position);
    extent = { center: bounds.getCenter(new THREE.Vector3()).y, span: 2 };
    updateLighting();
    animations = gltf.animations;
    mixer = animations.length ? new THREE.AnimationMixer(content) : null;
    action = null;
    playing = false;
    $('clip').replaceChildren(...animations.map((clip, i) => new Option(clip.name || `Clip ${i + 1}`, i)));
    $('clip').hidden = animations.length < 2;
    if (animations.length) chooseAnimation();
    for (const id of ['body', 'face', 'reset']) $(id).disabled = false;
    synchronizeAnimation();
    setCamera('body');
    tell(`${name} · ${animations.length ? `${animations.length} animation${animations.length === 1 ? '' : 's'}` : 'Still model'}`);
  }

  async function load(file) {
    const id = ++revision;
    const name = file?.name || 'Cesium Man';
    tell(`Loading ${name}…`);
    try {
      const bytes = file ? await file.arrayBuffer() : await fetch(sampleUrl).then((response) => {
        if (!response.ok) throw new Error('Sample unavailable');
        return response.arrayBuffer();
      });
      if (id !== revision) return;
      if (bytes.byteLength < 20 || new DataView(bytes).getUint32(0, true) !== 0x46546c67) throw new Error('Invalid GLB');
      const manager = new THREE.LoadingManager().setURLModifier((url) => {
        if (/^(blob:|data:)/i.test(url)) return url;
        throw new Error('External asset references are not supported');
      });
      const loader = new GLTFLoader(manager).setDRACOLoader(draco).setKTX2Loader(ktx).setMeshoptDecoder(MeshoptDecoder);
      const gltf = await loader.parseAsync(bytes, '');
      if (id !== revision) {
        disposeModel(gltf.scene);
        return;
      }
      useModel(gltf, name);
    } catch (error) {
      if (id !== revision) return;
      console.warn('GLB load failed:', error.message);
      tell(`Could not open ${name}. Choose a valid, self-contained GLB file.`);
    }
  }

  function resetFrameStats() {
    lastFrame = windowStart = undefined;
    frames = slowWindows = 0;
    $('fps').value = '— FPS';
    $('frame').value = '— ms';
  }

  function frame(now) {
    if (contextLost || document.hidden) return;
    const dt = Math.min(0.1, (now - (lastFrame ?? now)) / 1000);
    lastFrame = now;
    if (playing) {
      mixer.update(dt);
      renderer.shadowMap.needsUpdate = true;
    }
    orbit.update(dt);
    renderer.render(scene, camera);
    windowStart ??= now;
    frames++;
    const elapsed = now - windowStart;
    if (elapsed >= 1000) {
      const fps = Math.max(1, (frames - 1) * 1000 / elapsed);
      $('fps').value = `${Math.round(fps)} FPS`;
      $('frame').value = `${(1000 / fps).toFixed(1)} ms`;
      if ($('quality').value === 'auto' && model && fps < 27) {
        if (++slowWindows >= 2 && autoCap > 0.76) {
          autoCap = Math.max(0.75, autoCap - 0.15);
          resize();
          slowWindows = 0;
        }
      } else {
        slowWindows = 0;
      }
      windowStart = now;
      frames = 1;
    }
    frameId = requestAnimationFrame(frame);
  }

  $('sample').onclick = () => load();
  $('file').onchange = ({ target }) => {
    const file = target.files[0];
    target.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.glb')) {
      tell('Choose a .glb file.');
      return;
    }
    load(file);
  };
  $('animate').onclick = () => {
    playing = !playing;
    if (playing) action.play();
    action.paused = !playing;
    synchronizeAnimation();
  };
  $('clip').onchange = () => { chooseAnimation(); renderer.shadowMap.needsUpdate = true; };
  $('preset').onchange = activatePreset;
  for (const id of resources) $(id).oninput = updateLighting;
  for (const id of ['tone', 'exposure', 'background']) $(id).oninput = updateImage;
  $('body').onclick = () => setCamera('body');
  $('face').onclick = () => setCamera('face');
  $('reset').onclick = () => setCamera('body');
  $('quality').onchange = () => { autoCap = mobile.matches ? 1.15 : 1.5; resize(); };
  new ResizeObserver(resize).observe(viewport);
  document.addEventListener('visibilitychange', () => {
    cancelAnimationFrame(frameId);
    resetFrameStats();
    if (!document.hidden && !contextLost) frameId = requestAnimationFrame(frame);
  });
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    contextLost = true;
    cancelAnimationFrame(frameId);
    resetFrameStats();
    tell('Graphics context interrupted. Waiting for the browser to restore it…');
  });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    lights.resetEnvironment();
    updateLighting();
    tell('Graphics context restored.');
    if (!document.hidden) frameId = requestAnimationFrame(frame);
  });

  activatePreset();
  updateImage();
  resize();
  $('sample').disabled = $('file').disabled = false;
  frameId = requestAnimationFrame(frame);
  load();
}

try {
  start();
} catch (error) {
  console.error(error);
  tell('The 3D engine could not start on this device.');
}
