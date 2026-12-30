/**
 * Proposes sensor mappings for CPU temperature, drive temperatures and turning fans
 * from the output of "sensors -j". Nothing is stored here.
 */
const fs = require('fs');

// A suggestion is never made for an impossible reading
const MAX_FAN_RPM = 50000;
const MAX_TEMP_C = 110;

// The model from sysfs, '' if unknown. A chip name ends in the drive's address (lm-sensors, lib/sysfs.c).
function driveModel(chip) {
  const [driver, , host, hex] = [...chip.split('-'), ''];
  const addr = parseInt(driver === 'nvme' ? host : hex, 16);
  const part = (shift, mask, width = 1) => ((addr >>> shift) & mask).toString(16).padStart(width, '0');
  try {
    if (driver === 'nvme') { // nvme-pci-0700
      const dir = `/sys/bus/pci/devices/${part(16, 0xffff, 4)}:${part(8, 0xff, 2)}:${part(3, 0x1f, 2)}.${part(0, 7)}/nvme`;
      return fs.readFileSync(`${dir}/${fs.readdirSync(dir)[0]}/model`, 'utf8').trim();
    }
    // drivetemp-scsi-1-0: host, then channel, target and lun
    return fs.readFileSync(`/sys/class/scsi_device/${host}:${addr >> 8}:${(addr >> 4) & 15}:${addr & 15}/device/model`, 'utf8').trim();
  } catch {
    return '';
  }
}

// The name of a temperature worth suggesting, otherwise null
function temperatureName(chip, feature, features) {
  const [driver] = chip.split('-');
  const cpu = (driver === 'coretemp' && feature.startsWith('Package id')) ||
    (driver === 'k10temp' && feature === (features.Tdie ? 'Tdie' : 'Tctl')) ||
    driver === 'cpu_thermal';
  if (cpu) return 'CPU';
  if (driver !== 'drivetemp' && !(driver === 'nvme' && feature === 'Composite')) return null;

  const address = chip.slice(chip.indexOf('-', driver.length + 1) + 1);
  const model = driveModel(chip);
  return model ? `${model} (${address})` : `${driver === 'nvme' ? 'NVMe' : 'Disk'} ${address}`;
}

/**
 * @param {Object} raw - Parsed output of "sensors -j"
 * @param {string[]} mappedSources - Sources that already have a sensor
 * @returns {Object[]} suggestions; a stopped fan or an impossible value is never one
 */
function suggestSensors(raw, mappedSources = []) {
  const escape = (key) => key.replace(/\./g, '\\.');
  const suggestions = [];

  for (const [chip, features] of Object.entries(raw || {})) {
    for (const [feature, readings] of Object.entries(features)) {
      if (!readings || typeof readings !== 'object') continue; // "Adapter"
      for (const [key, value] of Object.entries(readings)) {
        const fan = /^fan\d+_input$/.test(key);
        if (!fan && !/^temp\d+_input$/.test(key)) continue;
        if (typeof value !== 'number' || value <= 0 || value > (fan ? MAX_FAN_RPM : MAX_TEMP_C)) continue;

        const source = [chip, feature, key].map(escape).join('.');
        const name = fan ? feature.replace(/^fan(\d+)$/, 'Fan $1') : temperatureName(chip, feature, features);
        if (!name || mappedSources.includes(source)) continue;

        const [type, subtype, unit] = fan ? ['fan', 'speed', 'rpm'] : ['temperature', 'temperature', '°C'];
        suggestions.push({ source, chip, feature, type, subtype, unit, name, value: Math.round(value * 100) / 100 });
      }
    }
  }

  // The dashboard tells sensors apart by name
  const same = (a, b) => a.type === b.type && a.name === b.name;
  const repeated = suggestions.filter((s) => suggestions.some((other) => other !== s && same(s, other)));
  for (const s of repeated) s.name = `${s.name} (${s.chip})`;

  return suggestions;
}

module.exports = { suggestSensors };
