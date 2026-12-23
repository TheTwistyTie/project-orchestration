// The launcher gives the pilot its own home. Use the resolved server home for RPC checks.
export function localPilot(home: string) {
  return /(?:^|[\\/])T3-Improvements[\\/]pilot-i[\\/]state[\\/]?$/iu.test(home);
}

// Horizon keeps the original profile path across upgrades. Project defaults do
// not grant network access or disable the operator's managed policy.
export function orchestrationDefaults(home: string) {
  return localPilot(home) || /(?:^|[\\/])HorizonStudio[\\/]pilot-i[\\/]state[\\/]?$/iu.test(home);
}
