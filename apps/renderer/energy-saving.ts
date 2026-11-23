import { createStore } from 'zustand/vanilla';
import { platform } from '#platform';

type Preference = 'auto' | 'on' | 'off';
type BatteryState = { charging: boolean; level: number };
interface BatteryManager extends EventTarget, BatteryState {}
export const ENERGY_PREFERENCE_KEY = 'pdf-viewer-energy-saving-v1';
const stored = platform.getPreference(ENERGY_PREFERENCE_KEY);
export const energySavingStore = createStore<{ preference: Preference; battery: BatteryState | null }>(() => ({
  preference: stored === 'on' || stored === 'off' ? stored : 'auto', battery: null,
}));
export function energySavingEnabled(state = energySavingStore.getState()) {
  if (state.preference !== 'auto') return state.preference === 'on';
  return state.battery !== null && (!state.battery.charging || state.battery.level < 0.3);
}
export function setEnergySaving(preference: Preference) {
  platform.setPreference(ENERGY_PREFERENCE_KEY, preference);
  energySavingStore.setState({ preference });
}
// Read the current mode when admitting tile work.
export const renderEnergyPolicy = {
  maxInFlight: () => energySavingEnabled() ? 1 : 2,
  demandWindowMs: () => energySavingEnabled() ? 0 : 60,
};
export function installBatteryMonitor() {
  let stopped = false;
  let battery: BatteryManager | undefined;
  let previousCharging: boolean | undefined;
  const update = () => {
    if (stopped || !battery) return;
    // Reset only on an observed reconnection, not initial discovery or level updates.
    const reconnected = previousCharging === false && battery.charging;
    previousCharging = battery.charging;
    if (reconnected) platform.setPreference(ENERGY_PREFERENCE_KEY, 'auto');
    energySavingStore.setState({
      battery: { charging: battery.charging, level: battery.level },
      ...(reconnected ? { preference: 'auto' as const } : {}),
    });
  };
  const navigatorWithBattery = navigator as Navigator & { getBattery?: () => Promise<BatteryManager> };
  if (navigatorWithBattery.getBattery) {
    void navigatorWithBattery.getBattery().then(value => {
      if (stopped) return;
      battery = value;
      battery.addEventListener('chargingchange', update);
      battery.addEventListener('levelchange', update);
      update();
    }).catch(() => { if (!stopped) energySavingStore.setState({ battery: null }); });
  }
  return () => {
    stopped = true;
    battery?.removeEventListener('chargingchange', update);
    battery?.removeEventListener('levelchange', update);
  };
}
