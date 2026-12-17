module.exports = ({ config }) => {
  const host = process.env.EXPO_PUBLIC_PERSONAL_SYNC_LAN_HOST;
  if (!host) return config;
  const octets = host.split('.');
  const ipv4 = octets.length === 4 && octets.every((octet) =>
    /^(0|[1-9][0-9]{0,2})$/.test(octet) && Number(octet) <= 255);
  const local = octets[0] === '10'
    || (octets[0] === '192' && octets[1] === '168')
    || (octets[0] === '172' && Number(octets[1]) >= 16 && Number(octets[1]) <= 31);
  if (!ipv4 || !local) throw new Error('LAN host must be a private IPv4 address');
  return {
    ...config,
    ios: {
      ...config.ios,
      infoPlist: {
        ...config.ios?.infoPlist,
        NSLocalNetworkUsageDescription: 'Personal Sync подключается к твоему хранилищу в домашней сети.',
        NSAppTransportSecurity: {
          NSAllowsLocalNetworking: true,
          NSExceptionDomains: {
            [host]: { NSExceptionAllowsInsecureHTTPLoads: true },
          },
        },
      },
    },
  };
};
