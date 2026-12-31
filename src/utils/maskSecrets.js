const MASK = 'SECRET';

// Free-form fields in Docker API responses that may carry credentials
const DOCKER_SECRET_FIELDS = new Set([
  'Args', 'Cmd', 'Command', 'Entrypoint', 'Test', 'Output', 'Description',
  'Options', 'DriverOpts', 'LogConfig', 'HttpProxy', 'HttpsProxy'
]);

/**
 * Mask every value, keep keys and structure
 * @param {*} value - Any JSON value
 * @returns {*} Masked copy
 */
const maskValues = (value) => {
  if (!value) return value;
  if (Array.isArray(value)) return value.map(maskValues);
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, maskValues(entry)]));
  }
  return MASK;
};

/**
 * Mask proxy addresses that contain credentials
 * @param {Object} settings - Proxy settings
 * @returns {Object} Masked copy
 */
const maskProxySettings = (settings) => Object.fromEntries(Object.entries(settings).map(([key, value]) =>
  [key, typeof value === 'string' && !value.includes('@') ? value : maskValues(value)]
));

/**
 * Mask passwords and the free-form driver options
 * @param {Object} settings - NUT settings
 * @returns {Object} Masked copy
 */
const maskNutSettings = (settings) => {
  const { server, monitor } = settings;
  return {
    ...settings,
    server: {
      ...server,
      ups: { ...server?.ups, extra: maskValues(server?.ups?.extra) },
      users: Array.isArray(server?.users) ? server.users.map(user => ({ ...user, password: MASK })) : []
    },
    monitor: { ...monitor, password: MASK }
  };
};

/**
 * Mask the file contents of a compose stack
 * @param {Object} stack - Compose stack or template
 * @returns {Object} Masked copy
 */
const maskComposeStack = (stack) => ({ ...stack, yaml: maskValues(stack.yaml), env: maskValues(stack.env) });

/**
 * Mask variables, labels and parameters of a container template
 * @param {Object} template - Container template
 * @returns {Object} Masked copy
 */
const maskTemplate = (template) => {
  const maskEntries = (entries) => Array.isArray(entries) ? entries.map(entry => ({ ...entry, value: MASK })) : entries;
  return {
    ...template,
    variables: maskEntries(template.variables),
    labels: maskEntries(template.labels),
    extra_parameters: maskValues(template.extra_parameters),
    post_parameters: maskValues(template.post_parameters)
  };
};

/**
 * Whether tokens without write access may read a Docker API path.
 * Everything not listed here is denied, e.g. archive, export and exec.
 * @param {string} pathname - Docker API path without query
 * @returns {boolean}
 */
const isDockerPathReadable = (pathname) => {
  const segments = pathname.split('/').filter(Boolean);
  if (segments[0]?.startsWith('v1.')) segments.shift();
  const [resource, ...rest] = segments;
  const last = rest[rest.length - 1];

  switch (resource) {
    case '_ping':
    case 'info':
    case 'version':
      return rest.length === 0;
    case 'containers':
      return rest.length === 1 ? last === 'json' : rest.length === 2 && ['json', 'logs', 'stats'].includes(last);
    case 'images':
      return last === 'json';
    case 'networks':
    case 'volumes':
      return rest.length <= 1;
    case 'system':
      return rest.length === 1 && last === 'df';
    default:
      return false;
  }
};

/**
 * Mask environment values and free-form fields in Docker API responses
 * @param {*} data - Parsed Docker API response
 * @returns {*} Masked copy
 */
const maskDockerResponse = (data) => JSON.parse(JSON.stringify(data, (key, value) => {
  if (key === 'Env' && Array.isArray(value)) {
    return value.map(entry => `${entry.split('=')[0]}=${MASK}`);
  }
  return DOCKER_SECRET_FIELDS.has(key) ? maskValues(value) : value;
}));

module.exports = {
  maskProxySettings,
  maskNutSettings,
  maskComposeStack,
  maskTemplate,
  isDockerPathReadable,
  maskDockerResponse
};
