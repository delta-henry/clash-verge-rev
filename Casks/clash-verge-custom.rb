cask "clash-verge-custom" do
  version "2.6.1,20261221"
  sha256 "339c9814c936df6d956685df9777a2bf10845018346f4268cb4226f55938c780"

  url "https://github.com/delta-henry/clash-verge-rev/releases/download/v#{version.csv.first}-custom.#{version.csv.second}/Clash.Verge_#{version.csv.first}_aarch64.dmg"
  name "Clash Verge Rev (Custom)"
  desc "Custom Clash Meta GUI with Sub-Store integration and zashboard-style proxies"
  homepage "https://github.com/delta-henry/clash-verge-rev"

  livecheck do
    url :url
    regex(/^v?(\d+(?:\.\d+)+)-custom\.(\d+)$/i)
    strategy :github_latest do |json, regex|
      match = json["tag_name"]&.match(regex)
      next if match.blank?

      "#{match[1]},#{match[2]}"
    end
  end

  conflicts_with cask: "clash-verge-rev"
  depends_on arch: :arm64
  depends_on :macos

  app "Clash Verge.app"

  postflight_steps do
    # Homebrew 7.x removed --no-quarantine; clear quarantine on ad-hoc signed custom builds.
    run "/usr/bin/xattr", args: ["-cr", "{{appdir}}/Clash Verge.app"]
  end

  uninstall quit: "io.github.clash-verge-rev.clash-verge-rev"

  zap trash: [
    "~/Library/Application Scripts/io.github.clash-verge-rev.clash-verge-rev",
    "~/Library/Application Support/io.github.clash-verge-rev.clash-verge-rev",
    "~/Library/Caches/io.github.clash-verge-rev.clash-verge-rev",
    "~/Library/Group Containers/io.github.clash-verge-rev.clash-verge-rev",
    "~/Library/WebKit/io.github.clash-verge-rev.clash-verge-rev",
  ]
end
