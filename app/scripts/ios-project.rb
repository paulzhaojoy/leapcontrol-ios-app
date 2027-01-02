require 'fileutils'
require 'json'
require 'xcodeproj'
require_relative 'ios-gmssl'

root = File.expand_path('..', __dir__)
package = JSON.parse(File.read(File.join(root, 'package.json')))
version = package.fetch('version')
project_root = File.join(root, 'ios', 'App')
project = Xcodeproj::Project.open(File.join(project_root, 'App.xcodeproj'))
native = File.join(root, 'native', 'ios')
main = project.targets.find { |target| target.name == 'App' }
app_group = project.main_group['App']
raise '找不到 Capacitor App target' unless main && app_group

def add_source(group, target, path)
  file = group.files.find { |entry| entry.path == path } || group.new_file(path)
  target.source_build_phase.add_file_reference(file, true)
end

GmSSL.prepare(project_root)
FileUtils.cp_r(File.join(native, 'VehicleSM'), project_root)
sm_group = project.main_group['VehicleSM'] || project.main_group.new_group('VehicleSM', 'VehicleSM')
add_source(sm_group, main, 'VehicleSM.c')
gm_group = project.main_group['GmSSL'] || project.main_group.new_group('GmSSL', 'GmSSL')
GmSSL::SOURCES.each do |path|
  file = gm_group.files.find { |entry| entry.path == path } || gm_group.new_file(path)
  build_file = main.source_build_phase.add_file_reference(file, true)
  # Limit exports in the Debug dylib and omit build-machine paths in C diagnostics.
  build_file.settings = { 'COMPILER_FLAGS' => '-fvisibility=hidden -UDEBUG -DDEBUG=0 -DENABLE_SHA2 -fmacro-prefix-map="$(SRCROOT)/GmSSL/"=GmSSL/' }
end
license = gm_group.files.find { |file| file.path == 'GmSSL-LICENSE.txt' } || gm_group.new_file('GmSSL-LICENSE.txt')
main.resources_build_phase.add_file_reference(license, true)

shared_widget_sources = %w[VehicleActionIntent.swift LeapWidgetStorage.swift QuickVehicleIntent.swift DirectQuickRuntime.swift]
(%w[LeapPlugins.swift LeapMapPlugin.swift LeapGlassNavigationPlugin.swift LeapCheckInPlugin.swift LeapReservationPlugin.swift LeapOfficialPagePlugin.swift LeapTripPlugin.swift TripRecorder.swift TripRecordingStore.swift VehicleShortcuts.swift RecordingShortcuts.swift LauncherShortcuts.swift VehicleKeyProtocol.swift VehicleCallCar.swift VehicleBluetoothPlugin.swift] + shared_widget_sources).each do |name|
  FileUtils.cp(File.join(native, name), File.join(project_root, 'App'))
  add_source(app_group, main, name)
end
delegate = File.join(project_root, 'App', 'SceneDelegate.swift')
source = File.read(delegate).gsub('= CAPBridgeViewController()', '= LeapBridgeViewController()')
# UIKit delivers a cold-start quick action only in the connection options.
unless source.include?('openLauncherShortcut(shortcutItem)')
  anchor = 'SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)'
  raise '找不到 SceneDelegate 场景连接入口' unless source.include?(anchor)
  source.sub!(anchor, anchor + "\n        if let shortcutItem = connectionOptions.shortcutItem { openLauncherShortcut(shortcutItem) }")
end
File.write(delegate, source)

app_delegate = File.join(project_root, 'App', 'AppDelegate.swift')
source = File.read(app_delegate)
unless source.include?('TripRecorder.shared.register()')
  pattern = /(func application\(_ application: UIApplication, didFinishLaunchingWithOptions [^\n]+\{)/
  raise '找不到 App 启动入口' unless source.match?(pattern)
  injection = "\n        #if compiler(>=6.2)\n        if #available(iOS 26.0, *) { TripRecorder.shared.register() }\n        #endif"
  File.write(app_delegate, source.sub(pattern) { |signature| signature + injection })
end
source = File.read(app_delegate)
unless source.include?('VehicleBluetoothPlugin.bootstrap()')
  File.write(app_delegate, source.sub(/(func application\(_ application: UIApplication, didFinishLaunchingWithOptions [^\n]+\{)/) {
    |signature| signature + "\n        VehicleBluetoothPlugin.bootstrap()"
  })
end

info_path = File.join(project_root, 'App', 'Info.plist')
info = Xcodeproj::Plist.read_from_path(info_path)
info['UISupportedInterfaceOrientations'] = ['UIInterfaceOrientationPortrait']
info['UISupportedInterfaceOrientations~ipad'] = ['UIInterfaceOrientationPortrait']
info['UIRequiresFullScreen'] = true
info['CFBundleURLTypes'] = [{ 'CFBundleURLName' => 'com.leapcontrol.app', 'CFBundleURLSchemes' => ['com.leapcontrol.app'] }]
info['UIApplicationShortcutItems'] = [
  ['unlock', '解锁', 'lock.open'],
  ['climate', '空调', 'snowflake'],
  ['walk', '步行到车', 'figure.walk'],
  ['find', '鸣笛寻车', 'speaker.wave.2']
].map do |action, title, symbol|
  {
    'UIApplicationShortcutItemType' => "com.leapcontrol.app.launcher.#{action}",
    'UIApplicationShortcutItemTitle' => title,
    'UIApplicationShortcutItemIconSymbolName' => symbol
  }
end
info['NSLocalNetworkUsageDescription'] = '读取你在本地网络中配置的 Home Assistant 车况和记录。'
info['NSFaceIDUsageDescription'] = '验证身份以使用本机保存的车辆操作密码。'
info['NSBluetoothAlwaysUsageDescription'] = '连接你已授权的零跑车辆，以便按你选择的方式自动解锁或闭锁。'
info['NSLocationWhenInUseUsageDescription'] = '用于靠近车辆时唤醒蓝牙钥匙感应，实现自动解锁或闭锁。'
info['NSLocationAlwaysAndWhenInUseUsageDescription'] = '用于在后台通过显著位置变化唤醒蓝牙钥匙感应，靠近车辆时自动解锁或闭锁。'
info['NSPhotoLibraryAddUsageDescription'] = '用于将导出的行程长图保存到系统相册。'
background_modes = (info['UIBackgroundModes'] || []) - ['location']
info['UIBackgroundModes'] = background_modes | ['processing', 'bluetooth-central', 'location']
info['BGTaskSchedulerPermittedIdentifiers'] = (info['BGTaskSchedulerPermittedIdentifiers'] || []) | ['$(PRODUCT_BUNDLE_IDENTIFIER).trip.manual', '$(PRODUCT_BUNDLE_IDENTIFIER).trip.*']
ats = { 'NSAllowsLocalNetworking' => true }
host = ENV['LEAPMORE_IOS_HA_HTTP_HOST']
if host && !host.empty?
  raise '仅支持显式 .local HA 明文主机' unless host.match?(/\A[a-z0-9][a-z0-9.-]*\.local\z/i)
  ats['NSExceptionDomains'] = { host.downcase => { 'NSExceptionAllowsInsecureHTTPLoads' => true, 'NSIncludesSubdomains' => false } }
end
info['NSAppTransportSecurity'] = ats
Xcodeproj::Plist.write_to_path(info, info_path)
groups = { 'com.apple.security.application-groups' => ['group.com.leapcontrol.app'] }
Xcodeproj::Plist.write_to_path(groups, File.join(project_root, 'App', 'LeapMore.entitlements'))

widget_folder = File.join(project_root, 'LeapWidget')
FileUtils.mkdir_p(widget_folder)
widget_sources = ['LeapWidget.swift', 'QuickVehicleControls.swift'] + shared_widget_sources
widget_sources.each { |name| FileUtils.cp(File.join(native, name), widget_folder) }
Xcodeproj::Plist.write_to_path(groups, File.join(widget_folder, 'LeapWidget.entitlements'))
Xcodeproj::Plist.write_to_path({
  'CFBundleDisplayName' => '零控 车辆',
  'CFBundleName' => '$(PRODUCT_NAME)',
  'CFBundleIdentifier' => '$(PRODUCT_BUNDLE_IDENTIFIER)',
  'CFBundleExecutable' => '$(EXECUTABLE_NAME)',
  'CFBundlePackageType' => 'XPC!',
  'CFBundleVersion' => '$(CURRENT_PROJECT_VERSION)',
  'CFBundleShortVersionString' => '$(MARKETING_VERSION)',
  'NSExtension' => { 'NSExtensionPointIdentifier' => 'com.apple.widgetkit-extension' }
}, File.join(widget_folder, 'Info.plist'))
widget_group = project.main_group['LeapWidget'] || project.main_group.new_group('LeapWidget', 'LeapWidget')
widget = project.targets.find { |target| target.name == 'LeapWidget' }
unless widget
  widget = project.new_target(:app_extension, 'LeapWidget', :ios, '15.0')
  main.add_dependency(widget)
  phase = main.new_copy_files_build_phase('Embed App Extensions')
  phase.symbol_dst_subfolder_spec = :plug_ins
  embedded = phase.add_file_reference(widget.product_reference)
  embedded.settings = { 'ATTRIBUTES' => ['RemoveHeadersOnCopy', 'CodeSignOnCopy'] }
end
widget_sources.each { |name| add_source(widget_group, widget, name) }
catalog = widget_group.files.find { |file| file.path == 'WidgetAssets.xcassets' } || widget_group.new_file('WidgetAssets.xcassets')
widget.resources_build_phase.add_file_reference(catalog, true)
[main, widget].each do |target|
  target.build_configurations.each do |config|
    settings = config.build_settings
    settings['DEVELOPMENT_TEAM'] = ENV['LEAPMORE_IOS_TEAM'] if ENV['LEAPMORE_IOS_TEAM']
    settings['CURRENT_PROJECT_VERSION'] = package.fetch('buildNumber').to_s
    settings['MARKETING_VERSION'] = version
    if target == main
      settings['SWIFT_INCLUDE_PATHS'] = ['$(inherited)', '$(SRCROOT)/VehicleSM']
      settings['HEADER_SEARCH_PATHS'] = ['$(inherited)', '$(SRCROOT)/GmSSL/include']
      settings['DEAD_CODE_STRIPPING'] = 'YES'
      settings['CODE_SIGN_ENTITLEMENTS'] = 'App/LeapMore.entitlements'
      settings['ASSETCATALOG_COMPILER_APPICON_NAME'] = 'AppIcon'
      settings['ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES'] = 'AppIconOriginal'
    else
      settings['CODE_SIGN_ENTITLEMENTS'] = 'LeapWidget/LeapWidget.entitlements'
      settings['INFOPLIST_FILE'] = 'LeapWidget/Info.plist'
      settings['PRODUCT_BUNDLE_IDENTIFIER'] = 'com.leapcontrol.app.widget'
      settings['PRODUCT_NAME'] = '$(TARGET_NAME)'
      settings['APPLICATION_EXTENSION_API_ONLY'] = 'YES'
      settings['SKIP_INSTALL'] = 'YES'
      settings['SWIFT_VERSION'] = '5.0'
      settings['TARGETED_DEVICE_FAMILY'] = '1,2'
    end
  end
end

{ 'AppIcon' => 'leaplink-icon-simple.png', 'AppIconOriginal' => 'leaplink-icon.png' }.each do |name, filename|
  icon_source = File.join(root, 'public', 'assets', filename)
  icon_catalog = File.join(project_root, 'App', 'Assets.xcassets', name + '.appiconset')
  FileUtils.mkdir_p(icon_catalog)
  target_icon = File.join(icon_catalog, 'LeapMore.png')
  system('swift', File.join(__dir__, 'ios-icon.swift'), icon_source, target_icon) || raise("无法生成 #{name} 图标")
  # Capacitor's starter icon is no longer referenced by the generated catalog.
  FileUtils.rm_f(File.join(icon_catalog, 'AppIcon-512@2x.png')) if name == 'AppIcon'
  File.write(File.join(icon_catalog, 'Contents.json'), JSON.pretty_generate({
    'images' => [{ 'filename' => 'LeapMore.png', 'idiom' => 'universal', 'platform' => 'ios', 'size' => '1024x1024' }],
    'info' => { 'author' => 'xcode', 'version' => 1 }
  }))
end
project.save
