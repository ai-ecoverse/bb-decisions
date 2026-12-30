// Draws a 3D model that turns with the pointer or the arrow keys. three.js is no part of
// the app bundle: it's fetched from the plugin's server when the first model is shown.
import type { Object3D } from "three";
import { threePath } from "../../lib/card-media";
// By name, so that only this part of it is in the bundle.
import { dependencies } from "../../package.json";

const load = (file: string) =>
  import(`/api/v1/plugins/decisions/http${threePath(dependencies.three, `${file}.js`)}`);

async function loadThree() {
  const [three, controls, environment, gltf, stl] = await Promise.all([
    load("three.module") as Promise<typeof import("three")>,
    load("OrbitControls") as Promise<typeof import("three/examples/jsm/controls/OrbitControls.js")>,
    load("RoomEnvironment") as Promise<
      typeof import("three/examples/jsm/environments/RoomEnvironment.js")
    >,
    load("GLTFLoader") as Promise<typeof import("three/examples/jsm/loaders/GLTFLoader.js")>,
    load("STLLoader") as Promise<typeof import("three/examples/jsm/loaders/STLLoader.js")>,
  ]);
  return { ...three, ...controls, ...environment, ...gltf, ...stl };
}
type Three = Awaited<ReturnType<typeof loadThree>>;

const TURNS: Readonly<Record<string, readonly [theta: number, phi: number]>> = {
  ArrowLeft: [-0.2, 0],
  ArrowRight: [0.2, 0],
  ArrowUp: [0, -0.2],
  ArrowDown: [0, 0.2],
};

async function parse(three: Three, bytes: ArrayBuffer, format: string): Promise<Object3D> {
  if (format === "stl") {
    const geometry = new three.STLLoader().parse(bytes);
    geometry.computeVertexNormals();
    // Drawings for printing have their height along z.
    geometry.rotateX(-Math.PI / 2);
    return new three.Mesh(
      geometry,
      new three.MeshStandardMaterial({ color: 0xb4b8bf, roughness: 0.6 }),
    );
  }
  const manager = new three.LoadingManager();
  // Its own textures only. A model must not have the browser ask anyone else for something.
  manager.setURLModifier((url) => (/^(?:blob|data):/u.test(url) ? url : "data:,"));
  return (await new three.GLTFLoader(manager).parseAsync(bytes, "")).scene;
}

/** Shows the model in `stage` until `signal` ends it. Draws only when something changes. */
export async function showModel(
  stage: HTMLElement,
  {
    src,
    format,
    label,
    signal,
  }: { src: string; format: string; label: string; signal: AbortSignal },
): Promise<void> {
  const [three, response] = await Promise.all([loadThree(), fetch(src, { signal })]);
  if (!response.ok) throw new Error(`The model could not be loaded: ${response.status}`);
  const model = await parse(three, await response.arrayBuffer(), format);
  const { center, radius } = new three.Box3()
    .setFromObject(model)
    .getBoundingSphere(new three.Sphere());
  if (!(radius > 0 && Number.isFinite(radius))) throw new Error("The model is empty.");
  signal.throwIfAborted();

  const renderer = new three.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  // Keeps the model's own colours, where bright light would wash them out.
  renderer.toneMapping = three.NeutralToneMapping;
  const canvas = renderer.domElement;
  const scene = new three.Scene().add(model);
  const environment = new three.PMREMGenerator(renderer);
  scene.environment = environment.fromScene(new three.RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.75;
  environment.dispose();

  const camera = new three.PerspectiveCamera(35);
  camera.position.copy(center).add(new three.Vector3(1, 0.7, 1.5));
  const controls = new three.OrbitControls(camera, canvas);
  controls.target.copy(center);
  // The wheel and a finger's way up or down stay the page's, so that a model never holds
  // up scrolling.
  controls.enableZoom = false;
  controls.enablePan = false;
  canvas.style.touchAction = "pan-y";

  const draw = () => renderer.render(scene, camera);
  const fit = () => {
    const { clientWidth, clientHeight } = stage;
    if (clientWidth === 0 || clientHeight === 0) return;
    renderer.setSize(clientWidth, clientHeight);
    camera.aspect = clientWidth / clientHeight;
    const half = Math.tan((camera.fov * Math.PI) / 360);
    const distance = (1.05 * radius) / Math.sin(Math.atan(half * Math.min(1, camera.aspect)));
    camera.near = (distance - radius) / 2;
    camera.far = distance + 2 * radius;
    camera.position.sub(center).setLength(distance).add(center);
    camera.updateProjectionMatrix();
    controls.update();
    draw();
  };
  const turn = (event: KeyboardEvent) => {
    const by = TURNS[event.key];
    if (by === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const place = new three.Spherical().setFromVector3(camera.position.clone().sub(center));
    place.theta += by[0];
    place.phi += by[1];
    camera.position.setFromSpherical(place.makeSafe()).add(center);
    controls.update();
  };
  controls.addEventListener("change", draw);
  canvas.addEventListener("keydown", turn);
  const resized = new ResizeObserver(fit);

  canvas.tabIndex = 0;
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", `${label}. The arrow keys turn it.`);
  canvas.className =
    "block cursor-grab rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:cursor-grabbing";
  stage.append(canvas);
  resized.observe(stage);
  fit();

  signal.addEventListener(
    "abort",
    () => {
      resized.disconnect();
      controls.dispose();
      renderer.dispose();
      // Gives the drawing back at once: a page can only have so many.
      renderer.forceContextLoss();
      canvas.remove();
    },
    { once: true },
  );
}
