import {initializeAppsignal} from "./appsignal.js";

initializeAppsignal();
await import("./server.js");
