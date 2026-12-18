const readyCopy={en:'🎉 *Your order is ready!*\n\nHello {customer_name},\n\nYour print order is ready for collection. ✅\n\n🏬 *Shop:* {shop_name}\n📦 *Order number:* {job_id}\n\nYou can collect your order from our shop at a time convenient for you.\n\nThank you for choosing our service! 💐\n\n*{shop_name}*',si:'🎉 *ඔබගේ ඇණවුම සූදානම්!*\n\nආයුබෝවන් {customer_name},\n\nඔබ අප වෙත ලබාදුන් මුද්‍රණ ඇණවුම සාර්ථකව සූදානම් කර ඇත. ✅\n\n🏬 *වෙළඳසැල:* {shop_name}\n📦 *ඇණවුම් අංකය:* {job_id}\n\nඔබට පහසු වේලාවක අපගේ වෙළඳසැලට පැමිණ ඔබගේ ඇණවුම ලබාගත හැකිය.\n\nඅපගේ සේවාව තෝරාගැනීම පිළිබඳව ස්තූතියි! 💐\n\n*{shop_name}*'} as const;
export const notificationTemplates = [
  {event:'price-confirmed',name:'Price confirmed',en:'The price for job {job_id} is confirmed. Total: Rs. {total_amount}',si:'{job_id} අංකය සහිත ඇණවුමේ මිල තහවුරු කර ඇත. මුළු මුදල: රු. {total_amount}'},
  {event:'files-received',name:'Files received',en:'We received your documents / photographs and are preparing your order.',si:'ඔබ එවූ ලේඛන / ඡායාරූප අප වෙත ලැබී ඇත. ඔබගේ ඇණවුම සකස් කරමින් පවතී.'},
  {event:'order-created',name:'Order created',en:'Your order is registered. Job Number: {job_id}',si:'ඔබගේ ඇණවුම ලියාපදිංචි කර ඇත. Job Number: {job_id}'},
  {event:'printing-started',name:'Printing started',en:'Printing has started for your order. Job Number: {job_id}',si:'ඔබගේ ඇණවුම මුද්‍රණය කිරීම ආරම්භ කර ඇත. Job Number: {job_id}'},
  {event:'ready-to-print',name:'Ready to print',en:'Your order is ready to print. Job Number: {job_id}',si:'ඔබගේ ඇණවුම මුද්‍රණය කිරීමට සූදානම්. රැකියා අංකය: {job_id}'},
  {event:'print-queued',name:'Order ready with bill',...readyCopy},
  {event:'print-completed',name:'Printing confirmed complete',en:'Your printing is complete. Job Number: {job_id}. Total: Rs. {total_amount}',si:'ඔබගේ මුද්‍රණ කටයුතු අවසන් වී ඇත. රැකියා අංකය: {job_id}. මුළු මුදල: රු. {total_amount}'},
  {event:'pickup',name:'Ready for pickup',...readyCopy},
  {event:'collected',name:'Order collected',en:'Your order collection is confirmed. Thank you for using our service!',si:'ඔබගේ ඇණවුම ලබාගැනීම තහවුරු කර ඇත. අපගේ සේවාව භාවිතා කළ ඔබට ස්තූතියි!'}
] as const;

export const silentPrintStage=(event:string)=>['ready-to-print','printing-started','print-completed','pickup'].includes(event);
