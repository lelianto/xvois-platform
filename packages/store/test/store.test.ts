import { describeStore } from "./suite.js";
import { MemoryStore } from "../src/index.js";

describeStore("MemoryStore", () => new MemoryStore());
