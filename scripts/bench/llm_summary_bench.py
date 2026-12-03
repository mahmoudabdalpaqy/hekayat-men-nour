import sys, time, resource
from llama_cpp import Llama
path=sys.argv[1]
t0=time.time(); llm=Llama(model_path=path,n_ctx=2048,n_threads=1,verbose=False); load=time.time()-t0
P=[
"[1] كان في قرية صغيرة على ضفة النيل تاجر اسمه سالم يبيع القمح. في موسم الحصاد جاء إليه رجل غريب واشترى عشرة أكياس ودفع ثمنها كاملا. وبعد ذهاب الرجل اكتشف سالم أنه أخذ منه ثمن اثني عشر كيسا بالخطأ، أي أن الرجل دفع زيادة قدرها كيسان.",
"[2] لم يخبر أحد سالما بالخطأ، ولم يكن في السوق من يراقب الحساب. لكن سالما ظل قلقا طوال الليل. وفي الصباح الباكر ركب حماره وسار ثلاثة أميال حتى وصل إلى الخان الذي ينزل فيه الغريب، وأعاد إليه الزيادة وهي ثمن كيسين.",
"[3] تعجب الغريب من أمانة سالم وقال له إنه سمع عن صدقه من قبل، ثم اشترى منه في ذلك اليوم مئة كيس أخرى. وصار سالم بعدها معروفا في القرى المجاورة، وكان الناس يقصدونه من بعيد لأنهم يثقون في ميزانه."]
sysmsg0="أنت ملخّص أمين. لخّص النص في ثلاث جمل بالعربية. استخدم فقط المعلومات الموجودة في المقاطع. بعد كل جملة اكتب رقم المقطع الذي أخذت منه المعلومة بين قوسين مثل [1]. لا تضف أي معلومة غير مذكورة."
sysmsg="لخّص القصة التالية في ثلاث جمل قصيرة تغطي بداية القصة ووسطها ونهايتها. كل جملة تنتهي برقم المقطع الذي أخذت منه المعلومة، مثل [2]. مثال على الشكل: سافر أحمد إلى المدينة [1]. لا تضف أي معلومة غير موجودة في المقاطع."
t=time.time()
out=llm.create_chat_completion(messages=[{"role":"system","content":sysmsg},{"role":"user","content":"\n\n".join(P)}],temperature=0,max_tokens=300)
dt=time.time()-t
u=out['usage']
print('LOAD s',round(load,1),'| WALL s',round(dt,1),'| prompt tok',u['prompt_tokens'],'| gen tok',u['completion_tokens'],'| gen tok/s approx',round(u['completion_tokens']/dt,2))
print('PEAK RSS MB',resource.getrusage(resource.RUSAGE_SELF).ru_maxrss//1024)
print(out['choices'][0]['message']['content'])
