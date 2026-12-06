// Only a live child proven to originate from an explicit spawn request is protected.
const explicitChildren = new WeakSet();
export function protectExplicitSpawn(agent) { explicitChildren.add(agent); }
export function hasExplicitSpawn(agent) { return explicitChildren.has(agent); }
