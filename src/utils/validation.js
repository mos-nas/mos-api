// Input validation helpers for values interpolated into root shell commands

// Known block device names, optional /dev/ prefix, optional mapper/ form
// e.g. sda, sda1, nvme0n1p2, mmcblk0p1, md1, nmd2, dm-0, zram0, loop3, mapper/luks-abc123
const DEVICE_NAME_RE = /^(?:\/dev\/)?(?:n?md\d+|sd[a-z]\d*|hd[a-z]\d*|vd[a-z]\d*|xvd[a-z]\d*|nvme\d+n\d+(?:p\d+)?|mmcblk\d+(?:p\d+)?|dm-\d+|zram\d+|loop\d+|mapper\/[a-z0-9][a-z0-9_-]*)$/i;

// mount -o value: comma-separated options, no spaces or shell metacharacters
const MOUNT_OPTIONS_RE = /^[a-z0-9][a-z0-9.,_=-]*$/i;

const isValidDeviceName = (device) =>
  typeof device === 'string' && DEVICE_NAME_RE.test(device);

const isValidMountOptions = (options) =>
  typeof options === 'string' && options.length > 0 && MOUNT_OPTIONS_RE.test(options);

// Prefix marking a thrown error as a client validation error (HTTP 400).
// Service validation messages must start with it; routes/services detect it
// via isValidationError instead of hard-coded message prefixes.
const VALIDATION_ERROR_PREFIX = 'Invalid ';

const isValidationError = (error) =>
  typeof error?.message === 'string' && error.message.startsWith(VALIDATION_ERROR_PREFIX);

module.exports = { isValidDeviceName, isValidMountOptions, isValidationError };
