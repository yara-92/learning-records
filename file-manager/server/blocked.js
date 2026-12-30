/** 禁止上传/重命名为的扩展名（可执行文件、脚本、服务端页面、快捷方式等） */
export const BLOCKED_EXT_LIST = [
  'exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'pif', 'dll', 'sys', 'lnk', 'cpl', 'reg', 'hta', 'msc', 'gadget',
  'ps1', 'psm1', 'vbs', 'vbe', 'wsf', 'wsh', 'jse', 'jar', 'sh', 'bash', 'zsh', 'csh', 'command', 'app', 'apk',
  'php', 'phtml', 'php3', 'php4', 'php5', 'phar', 'jsp', 'jspx', 'asp', 'aspx', 'cgi', 'pl', 'htaccess'
]
