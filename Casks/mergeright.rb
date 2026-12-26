cask "mergeright" do
  version "0.2.17"
  sha256 "349b54eedc5b0d283366cffbd25ac61329f967a78df1c87dec76d2720c357623"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.17/MergeRight-0.2.17-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
