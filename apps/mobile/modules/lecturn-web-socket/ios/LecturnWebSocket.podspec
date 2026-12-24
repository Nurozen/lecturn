Pod::Spec.new do |s|
  s.name = 'LecturnWebSocket'
  s.version = '1.0.0'
  s.summary = 'WebSocket client with permessage-deflate for Lecturn mobile.'
  s.description = 'React Native ships SocketRocket on iOS, which never negotiates compression. This module dials the Lecturn server through URLSessionWebSocketTask, which offers permessage-deflate on its own.'
  s.author = 'Lecturn Tools'
  s.homepage = 'https://lecturn.cloudgatherer.net'
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
