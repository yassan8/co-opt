// Stable public filenames shared by the build, publisher and download page.
export const platforms = ['windows-x64', 'macos-arm64'];
export function assetsFor(version, platform) {
  if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version)
    || !platforms.includes(platform)) throw new Error('Unsupported build');
  return {
    desktop: 'co-opt-desktop-' + version + '-' + platform + (platform === 'windows-x64' ? '-setup.exe' : '.zip'),
    tools: 'co-opt-cli-mcp-' + version + '-' + platform + '.zip',
  };
}
