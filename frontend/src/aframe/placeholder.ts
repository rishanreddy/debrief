import type { Group, Object3D } from 'three';
import { THREE } from './runtime';

export function createPlaceholder(): Group {
  const root = new THREE.Group();
  root.name = 'Demo robot';
  const steel = new THREE.MeshStandardMaterial({ color: '#9aa9b8', metalness: 0.65, roughness: 0.4 });
  const blue = new THREE.MeshStandardMaterial({ color: '#2b79a9', metalness: 0.35, roughness: 0.5 });
  const rubber = new THREE.MeshStandardMaterial({ color: '#26313e', roughness: 0.92 });
  const orange = new THREE.MeshStandardMaterial({ color: '#dd9d48', metalness: 0.25, roughness: 0.5 });
  function group(parent: Object3D, name: string): Group {
    const child = new THREE.Group(); child.name = name; parent.add(child); return child;
  }
  function box(parent: Object3D, name: string, size: [number, number, number],
    position: [number, number, number], material = steel) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
    mesh.name = name; mesh.position.set(...position); parent.add(mesh); return mesh;
  }
  function motor(parent: Object3D, name: string, position: [number, number, number]) {
    const assembly = group(parent, name); assembly.position.set(...position);
    const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.2, 16), steel);
    housing.name = 'Motor housing'; housing.rotation.z = Math.PI / 2; assembly.add(housing);
    box(assembly, 'Controller', [0.07, 0.11, 0.11], [0.14, 0, 0], orange);
    box(assembly, 'Mount', [0.3, 0.025, 0.16], [0, -0.07, 0]);
  }
  const chassis = group(root, 'Chassis');
  for (const x of [-0.52, 0.52]) box(chassis, 'Side rail', [0.06, 0.12, 1.1], [x, 0.28, 0]);
  for (const z of [-0.52, 0.52]) box(chassis, 'Cross rail', [1.04, 0.12, 0.06], [0, 0.28, z]);
  box(chassis, 'Belly pan', [0.95, 0.025, 0.85], [0, 0.22, 0], blue);
  const drivetrain = group(root, 'Drivetrain');
  for (const x of [-0.58, 0.58]) {
    for (const z of [-0.38, 0, 0.38]) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.09, 20), rubber);
      wheel.name = `${x < 0 ? 'Left' : 'Right'} wheel ${z}`;
      wheel.position.set(x, 0.14, z); wheel.rotation.z = Math.PI / 2; drivetrain.add(wheel);
    }
  }
  motor(drivetrain, 'Front left motor', [-0.34, 0.4, 0.35]);
  motor(drivetrain, 'Front right motor', [0.34, 0.4, 0.35]);
  const intake = group(root, 'Intake');
  for (const x of [-0.4, 0.4]) {
    box(intake, 'Upright', [0.045, 1.05, 0.055], [x, 0.86, -0.32], blue);
    box(intake, 'Intake arm', [0.045, 0.07, 0.6], [x, 0.6, 0.53]);
  }
  box(intake, 'Top brace', [0.85, 0.07, 0.06], [0, 1.35, -0.32]);
  const roller = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.82, 16), orange);
  roller.name = 'Roller'; roller.position.set(0, 0.61, 0.8); roller.rotation.z = Math.PI / 2; intake.add(roller);
  motor(intake, 'Intake motor', [0.32, 0.77, 0.62]);
  box(intake, 'Intake controller', [0.13, 0.1, 0.09], [-0.3, 0.4, 0.25], orange);
  const electronics = group(root, 'Electronics');
  box(electronics, 'Battery', [0.2, 0.2, 0.3], [0, 0.34, -0.22], rubber);
  box(electronics, 'Power distribution', [0.22, 0.07, 0.18], [0.22, 0.35, 0], orange);
  box(electronics, 'Drive encoder', [0.11, 0.06, 0.11], [-0.22, 0.37, 0], blue);
  return root;
}
