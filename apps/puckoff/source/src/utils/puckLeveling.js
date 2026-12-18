// Recovered-source stub.
//
// contexts/AuthContext.jsx imports { createPuckInstance } from this module
// but never calls it (the only occurrence in the recovered source is the
// import itself, and the module is absent from the original build's
// sourcemap — webpack dropped it as an unused import). This stub keeps the
// recovered tree buildable without inventing behaviour the shipped game
// never had. Puck instances in the shipped build come from the server
// profile (see AuthContext `pucks` state), not from here.
export function createPuckInstance() {
  return null;
}
export default createPuckInstance;
