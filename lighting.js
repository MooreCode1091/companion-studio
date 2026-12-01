import * as THREE from 'three';

export const presets = {
  soft: { env: 0.95, key: 2.3, azimuth: -35, elevation: 42, shadow: 0.70, color: 0xffeddf, fill: 0.25, rim: 1.1, ambient: 0.21, panel: 4.5, width: 9 },
  portrait: { env: 0.8, key: 3.15, azimuth: -47, elevation: 31, shadow: 0.8, color: 0xffdfc0, fill: 0.28, rim: 1.75, ambient: 0.17, panel: 5.5, width: 15 },
  daylight: { env: 1.35, key: 3.35, azimuth: 39, elevation: 63, shadow: 0.65, color: 0xfff3dc, fill: 0.32, rim: 0.65, ambient: 0.36, panel: 5.8, width: 6 },
  dramatic: { env: 0.45, key: 4.6, azimuth: 68, elevation: 36, shadow: 0.95, color: 0xffc9a9, fill: 0.10, rim: 2.2, ambient: 0.10, panel: 8, width: 33 },
};

function direction(azimuth, elevation) {
  const az = THREE.MathUtils.degToRad(azimuth);
  const el = THREE.MathUtils.degToRad(elevation);
  return new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
}

// A linear HDR equirectangular studio image. Softbox pixels exceed 1.0,
// so roughness-filtered reflections retain the panel's relative brightness.
function studioImage(preset) {
  const width = 256;
  const height = 128;
  const pixels = new Uint16Array(width * height * 4);
  const panels = [
    { at: direction(0, 38), color: new THREE.Color(preset.color), power: preset.panel, focus: preset.width },
    { at: direction(78, 20), color: new THREE.Color(0xc1d8ff), power: 1.45, focus: 9 },
    { at: direction(-129, 36), color: new THREE.Color(0xe4eaff), power: 2.8, focus: 17 },
    { at: direction(172, 79), color: new THREE.Color(0xffffff), power: 1.2, focus: 8 },
  ];
  for (let j = 0; j < height; j++) {
    const el = ((j + 0.5) / height - 0.5) * Math.PI;
    for (let i = 0; i < width; i++) {
      const az = ((i + 0.5) / width - 0.5) * Math.PI * 2;
      const y = Math.sin(el);
      const x = Math.cos(az) * Math.cos(el);
      const z = Math.sin(az) * Math.cos(el);
      const base = preset.ambient * (0.55 + 0.45 * Math.max(y, 0));
      let r = base, g = base, b = base * 1.07;
      for (const panel of panels) {
        const dot = x * panel.at.x + y * panel.at.y + z * panel.at.z;
        const value = panel.power * Math.exp((dot - 1) * panel.focus);
        r += panel.color.r * value;
        g += panel.color.g * value;
        b += panel.color.b * value;
      }
      const k = (i + j * width) * 4;
      pixels[k] = THREE.DataUtils.toHalfFloat(r);
      pixels[k + 1] = THREE.DataUtils.toHalfFloat(g);
      pixels[k + 2] = THREE.DataUtils.toHalfFloat(b);
      pixels[k + 3] = THREE.DataUtils.toHalfFloat(1);
    }
  }
  const texture = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

export function createLighting(scene, renderer, floor) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const environments = new Map();
  const key = new THREE.DirectionalLight();
  const fill = new THREE.DirectionalLight(0xc1d8ff);
  const rim = new THREE.DirectionalLight(0xdce7ff);
  key.castShadow = true;
  key.shadow.bias = -0.00012;
  key.shadow.normalBias = 0.012;
  key.shadow.radius = 3;
  scene.add(key, key.target, fill, fill.target, rim, rim.target);

  function environment(name) {
    if (!environments.has(name)) {
      const image = studioImage(presets[name]);
      try {
        environments.set(name, pmrem.fromEquirectangular(image));
      } finally {
        image.dispose();
      }
    }
    return environments.get(name).texture;
  }

  return {
    apply(name, settings, extent) {
      const preset = presets[name];
      scene.environment = environment(name);
      scene.environmentIntensity = settings.env;
      scene.environmentRotation.y = THREE.MathUtils.degToRad(settings.azimuth);
      key.color.setHex(preset.color);
      key.intensity = settings.key;
      fill.intensity = preset.fill;
      rim.intensity = preset.rim;
      for (const [light, azimuth, elevation] of [[key, settings.azimuth, settings.elevation], [fill, settings.azimuth + 92, 28], [rim, settings.azimuth + 157, 49]]) {
        light.target.position.set(0, extent.center, 0);
        light.position.copy(direction(azimuth, elevation).multiplyScalar(extent.span * 2.5).add(light.target.position));
      }
      const size = extent.span * 0.78;
      Object.assign(key.shadow.camera, { left: -size, right: size, top: size, bottom: -size, near: extent.span * 0.15, far: extent.span * 5 });
      key.shadow.camera.updateProjectionMatrix();
      key.shadow.normalBias = extent.span * 0.003;
      key.shadow.intensity = settings.shadow;
      key.castShadow = settings.shadow > 0 && settings.key > 0;
      floor.visible = key.castShadow;
      // Relative key contribution determines how much shadow remains under HDR fill.
      floor.material.opacity = 0.58 * settings.key / (settings.key + settings.env + 0.25);
      return key;
    },
    setShadowResolution(size) {
      if (key.shadow.mapSize.x === size) return;
      key.shadow.mapSize.set(size, size);
      key.shadow.map?.dispose();
      key.shadow.map = null;
      key.shadow.needsUpdate = true;
    },
    resetEnvironment() {
      for (const target of environments.values()) target.dispose();
      environments.clear();
    },
  };
}
