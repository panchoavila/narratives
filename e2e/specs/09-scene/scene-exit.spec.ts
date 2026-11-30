// Leaving 3D plays the entry backwards on the canvas demo (sites/canvas): the
// turn and the layers come back on the entry's curve reversed, the short way after
// any orbit, keeping perspective until flat. See e2e/helpers/scene-inspection.ts.
import { defineSceneExitSpecs } from '../../helpers/scene-inspection';

defineSceneExitSpecs('canvas', 'the canvas demo');
