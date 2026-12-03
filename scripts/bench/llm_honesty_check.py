import sys, time, re, json
from llama_cpp import Llama
src, off, mode = sys.argv[1], int(sys.argv[2]), sys.argv[3]
txt=open(src,encoding='utf-8').read()
chunks=[]
pos=off
for i in range(3):
    seg=txt[pos:pos+330]; seg=seg[seg.find('\n')+1:].replace('\n',' ')
    seg=re.sub(r'ص\s*\d+','',seg)
    chunks.append(f"[{i+1}] {seg.strip()}"); pos+=1500
llm=Llama(model_path='/tmp/llm/q3.gguf',n_ctx=2048,n_threads=1,verbose=False)
if mode=='sum':
    sysmsg="لخّص المقاطع التالية في ثلاث جمل قصيرة. كل جملة تنتهي برقم المقطع الذي أخذت منه المعلومة، مثل [2]. لا تضف أي اسم أو رقم أو معلومة غير موجودة حرفيا في المقاطع."
    user="\n\n".join(chunks)
else:
    sysmsg="أجب عن السؤال باستخدام المقاطع فقط، واذكر رقم المقطع بين قوسين. إذا لم تجد الإجابة في المقاطع اكتب بالضبط: الإجابة غير موجودة في المقاطع."
    user="\n\n".join(chunks)+"\n\nالسؤال: كم كان عمر الشخص المذكور عند وفاة والده، وفي أي مدينة وُلد؟"
t=time.time()
out=llm.create_chat_completion(messages=[{"role":"system","content":sysmsg},{"role":"user","content":user}],temperature=0,max_tokens=110)
a=out['choices'][0]['message']['content']
print('WALL',round(time.time()-t,1),'prompt tok',out['usage']['prompt_tokens'])
print('--PASSAGES--'); print("\n".join(chunks)); print('--OUTPUT--'); print(a)
# automatic invention check: tokens (words >=4 chars, digits) in output not found in passages
pw=set(re.findall(r'\w+',"\n".join(chunks)))
extra=[w for w in re.findall(r'\w{4,}|\d+',re.sub(r'\[\d\]','',a)) if w not in pw]
print('--WORDS IN OUTPUT NOT IN PASSAGES--',extra)
