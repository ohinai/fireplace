import type { Vec3 } from '../math';
import { MAT, type MeshBuilder } from './geometry';

// Grass, where a fire is lit in the open: tufts round the trodden ground of a camp in a mountain
// meadow, clumps of dry grass in the sand of the desert. A tuft is two upright cards, crossed; the
// shader draws the blades on them and leaves out the rest (MAT.grass: uv across the card from its
// middle and up from the ground, in m; extra: the tuft's height, how dry it is, a seed).

/**
 * A tuft of grass standing at `at`, `height` tall. `dry`: 0 green, 1 gone to gold, toward 2 the
 * pale straw of desert grass. A tuft `inFlower` carries a few spikes of flowers (lupine,
 * paintbrush).
 */
export function tuft(m: MeshBuilder, at: Vec3, height: number, dry: number, seed: number, inFlower = false) {
  const half = 0.5 * height;
  const turn = seed * 2.4;
  m.with([height, Math.min(dry, 1.99) + (inFlower ? 2 : 0), seed % 997], () => {
    for (let k = 0; k < 2; k++) {
      const a = turn + (k * Math.PI) / 2;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      const corner = (u: number, v: number): Vec3 => [at[0] + c * u * half, at[1] - 0.01 + v * height * 1.03, at[2] + s * u * half];
      for (const [u, v] of [[-1, 0], [1, 0], [1, 1], [-1, 0], [1, 1], [-1, 1]]) m.vertex(corner(u, v), [-s, 0, c], [u * half, v * height * 1.03 - 0.01], MAT.grass);
    }
  });
}
