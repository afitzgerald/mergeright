cask "mergeright" do
  version "0.2.3"
  sha256 "ea0caecd34543cd784ca9dc55210787270606cad57d14cfc437720253ac6ed30"

  url "https://github.com/afitzgerald/mergeright-tauri/releases/download/mac-v0.2.3/MergeRight-0.2.3-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
