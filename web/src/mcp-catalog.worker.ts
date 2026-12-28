// Read only the local engine's tool schema. No project or console input crosses threads.
import { engine } from "./engine.ts";

void engine.init().then(() => engine.describeTools()).then(
  manifest => self.postMessage(manifest),
  () => self.postMessage(null),
);
