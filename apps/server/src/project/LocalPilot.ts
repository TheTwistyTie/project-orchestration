// The launcher gives the pilot its own home. Use the resolved server home for RPC checks.
export function localPilot(home: string) {
  return /(?:^|[\\/])T3-Improvements[\\/]pilot-i[\\/]state[\\/]?$/iu.test(home);
}
