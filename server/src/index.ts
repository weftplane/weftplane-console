import { loadConfig } from "./config.js";
import { createApp, type Deps } from "./app.js";
import { coreFetchFactory } from "./core.js";

const cfg = loadConfig();
const deps: Deps = { core: coreFetchFactory(cfg.coreUrl) };
const app = createApp(cfg, deps);

app.listen(cfg.port, () => {
  console.log(`weftplane-console BFF on :${cfg.port} (core=${cfg.coreUrl} devProxy=${cfg.devProxy} pickup=${cfg.pickupEnabled})`);
});
