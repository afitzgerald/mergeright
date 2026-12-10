cask "mergeright" do
  version "0.2.2"
  sha256 "04bc43e0c6f160ce9e1ec13a8e8963f8058eecdf72489b000a2f4d9f77a51582"

  url "https://github.com/afitzgerald/mergeright-tauri/releases/download/mac-v0.2.2/MergeRight-0.2.2-arm64.zip"
  name "MergeRight"
  desc "Inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright-tauri"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
