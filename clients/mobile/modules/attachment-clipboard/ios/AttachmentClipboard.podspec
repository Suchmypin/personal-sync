Pod::Spec.new do |s|
  s.name           = 'AttachmentClipboard'
  s.version        = '0.1.0'
  s.summary        = 'LocalSync file clipboard'
  s.description    = 'Copies a cached LocalSync attachment to the iOS pasteboard.'
  s.homepage       = 'https://github.com/Suchmypin/personal-sync'
  s.license        = { :type => 'Private' }
  s.author         = 'LocalSync'
  s.source         = { :path => '.' }
  s.platform       = :ios, '16.4'
  s.swift_version  = '5.0'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'Expo'
  s.source_files = '**/*.{h,m,swift}'
end
