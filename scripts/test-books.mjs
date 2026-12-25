// The hadith rule of the library door: a book is named only when the WHOLE wording stands there.
// Run: node scripts/test-books.mjs   (no internet needed)
import assert from 'node:assert/strict';
import { wholeIn } from '../api/_lib/books.js';
const bukhari378 = 'إِنَّمَا جُعِلَ الإِمَامُ لِيُؤْتَمَّ بِهِ، فَإِذَا كَبَّرَ فَكَبِّرُوا، وَإِذَا رَكَعَ فَارْكَعُوا، وَإِذَا سَجَدَ فَاسْجُدُوا';
const nasai921 = 'إِنَّمَا جُعِلَ الإِمَامُ لِيُؤْتَمَّ بِهِ فَإِذَا كَبَّرَ فَكَبِّرُوا وَإِذَا قَرَأَ فَأَنْصِتُوا';
assert.equal(wholeIn('إنما جعل الإمام ليؤتم به فإذا كبر فكبروا وإذا قرأ فأنصتوا', bukhari378), false);
assert.equal(wholeIn('إنما جعل الإمام ليؤتم به فإذا كبر فكبروا وإذا قرأ فأنصتوا', nasai921), true);
assert.equal(wholeIn('إنما جعل الإمام ليؤتم به', bukhari378), true);
assert.equal(wholeIn('لا تفعلوا إلا بأم القرآن فإنه لا صلاة لمن لم يقرأ بها', 'لَا صَلَاةَ لِمَنْ لَمْ يَقْرَأْ بِفَاتِحَةِ الْكِتَابِ'), false);
assert.equal(wholeIn('صدقة تصدق الله تعالى بها عليكم فاقبلوا صدقته', 'فَقَالَ صَدَقَةٌ تَصَدَّقَ اللَّهُ بِهَا عَلَيْكُمْ فَاقْبَلُوا صَدَقَتَهُ'), true);
assert.equal(wholeIn('فلا يقرأن أحد منكم شيئا من القرآن إذا جهرت بالقراءة إلا بأم القرآن', 'فلا يقرأن أحد منكم شيئا من القرآن إذا جهرت بالقراءة بأم القرآن'), false);   // a missing «except»
// two words are missing out of nineteen, and they are the disputed ones
assert.equal(wholeIn('إنما جعل الإمام ليؤتم به فإذا كبر فكبروا وإذا قرأ فأنصتوا وإذا قال سمع الله لمن حمده فقولوا ربنا لك الحمد', 'إنما جعل الإمام ليؤتم به فإذا كبر فكبروا وإذا ركع فاركعوا وإذا رفع فارفعوا وإذا قال سمع الله لمن حمده فقولوا ربنا لك الحمد وإذا سجد فاسجدوا'), false);
assert.equal(wholeIn('لعلكم تقرؤن خلف إمامكم قلنا نعم يا رسول الله قال فلا تفعلوا إلا بفاتحة الكتاب', 'لعلكم تقرءون خلف إمامكم قلنا نعم هذا يا رسول الله قال لا تفعلوا إلا بفاتحة الكتاب'), true);
console.log('books: the hadith rule holds');
