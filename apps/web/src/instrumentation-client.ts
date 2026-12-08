import { z } from "zod";

// Runs before the app's own client code. Zod otherwise probes `new Function` for a faster parser,
// which a strict content security policy reports as a violation even though the probe is caught.
z.config({ jitless: true });
