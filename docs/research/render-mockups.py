from PIL import Image,ImageDraw,ImageFont
from pathlib import Path
from functools import lru_cache
import argparse

# Design-only illustration generator. Not an Editor runtime or verification test.
parser=argparse.ArgumentParser(description='Render eight Research Editor design mockups (synthetic data).')
parser.add_argument('--output',type=Path,required=True,help='Output directory outside the repository')
parser.add_argument('--font-dir',type=Path,default=Path('/usr/share/fonts/opentype/noto'),help='Directory containing NotoSansCJK Regular and Bold TTC')
args=parser.parse_args()
out=args.output.resolve()
repo_root=Path(__file__).resolve().parents[2]
if out==repo_root or repo_root in out.parents:
    parser.error('Generated images must stay outside the repository')
out.mkdir(parents=True,exist_ok=True)
N=['質問票','インタビュー','アフィニティマップ','分析マトリクス','集計ダッシュボード','ジャーニーマップ','ペルソナ','施策優先順位']
S=['questionnaire','interview','affinity','matrix','dashboard','journey','persona','prioritization']
subs=['調査目的と質問項目を設定する。確定版は回答と紐づきます。','記録の原文を選択し、分析に使う根拠とコードを作成。','発言をテーマ別に分類し、共通点と反証をまとめる。','参加者とテーマを横断比較。セルから原文へ移動できます。','回答分布と有効回答数を確認し、集計条件を明示。','業務ステージごとに観察事実と改善機会を整理。','観察から利用者像を仮説化し、代表性の限界と反例を記録。','根拠を持つ改善案を影響度・工数・確信度で比較。']
Q=['同じ内容を何度も入力する','承認がどこで止まったか分からない','通知が多く重要なものを見落とす','承認状況は確認できている']
T=['入力の重複','進捗の把握','通知の負担']
BG='#f3f7f5'; WHITE='#ffffff'; INK='#223a35'; MUT='#678079'; LINE='#d7e4de'; GREEN='#216f64'; LIGHT='#e2f2ea'; AMBER='#fff2d8'; BROWN='#88632c'
@lru_cache(None)
def font(size,bold=False):return ImageFont.truetype(str(args.font_dir / ('NotoSansCJK-'+('Bold' if bold else 'Regular')+'.ttc')),size,index=0)
def txt(x,y,s,size=16,color=INK,bold=False):d.text((x,y),s,font=font(size,bold),fill=color,anchor='lt')
def wrap(s,w,size=15,bold=False):
 f=font(size,bold); lines=[]
 for seg in s.split('\n'):
  line=''
  for ch in seg:
   if line and f.getlength(line+ch)>w:lines.append(line);line=ch
   else:line+=ch
  lines.append(line)
 return lines
def para(x,y,s,w,size=15,color=INK,bold=False,leading=8):
 for l in wrap(s,w,size,bold):txt(x,y,l,size,color,bold);y+=size+leading
 return y
def box(x,y,w,h,fill=WHITE,stroke=LINE,r=10):d.rounded_rectangle((x,y,x+w,y+h),radius=r,fill=fill,outline=stroke,width=1)
def line(x,y,x2,y2,col=LINE,width=1):d.line((x,y,x2,y2),fill=col,width=width)
def tag(x,y,s,fill=LIGHT,color=GREEN):
 w=int(font(12,True).getlength(s))+20;box(x,y,w,26,fill,fill,13);txt(x+10,y+5,s,12,color,True);return w
def panel(x,y,w,h,title):
 box(x,y,w,h);txt(x+16,y+16,title,17,INK,True);return y+50
def field(y,label,value):
 txt(1160,y,label,12,MUT,True);y=para(1160,y+25,value,247,15);line(1160,y+6,1405,y+6);return y+21
def ev(x,y,w,i):
 h=125 if i in [1,2] else 104
 box(x,y,w,h,AMBER if i==3 else '#f5faf7', '#efd7a2' if i==3 else LINE)
 txt(x+12,y+12,f'E0{i+1}  /  P0{i+1}',12,MUT,True)
 y2=para(x+12,y+38,'「'+Q[i]+'」',w-24,15,INK,True,5)
 tag(x+12,y2+3,'反証' if i==3 else '支持', AMBER if i==3 else LIGHT,BROWN if i==3 else GREEN)
 return y+h+12
def metric(x,y,w,label,value,detail):
 box(x,y,w,100);txt(x+14,y+13,label,13,MUT);txt(x+14,y+35,value,29,GREEN,True);txt(x+14,y+77,detail,12,MUT)
def base(i,title):
 global im,d
 im=Image.new('RGB',(1440,900),BG);d=ImageDraw.Draw(im)
 d.rectangle((0,0,1440,68),fill=WHITE);line(0,68,1440,68)
 box(24,17,34,34,GREEN,GREEN,9);txt(34,23,'R',21,WHITE,True);txt(70,23,'Research Editor',21,INK,True);line(259,21,259,48);txt(280,25,'申請業務の使いやすさ',16)
 tag(1090,21,'合成データ',AMBER,BROWN);txt(1200,25,'調査版 v1',13,MUT);txt(1311,25,'● 保存済み',13,GREEN)
 d.rectangle((0,69,230,864),fill=WHITE);line(230,69,230,864)
 txt(25,100,'調査ワークスペース',12,MUT,True)
 for j,n in enumerate(N):
  y=138+j*51
  if i==j:box(12,y,206,44,LIGHT,LIGHT,8)
  txt(25,y+13,['▤','◉','▦','▥','▥','→','◎','◇'][j],17,GREEN if i==j else MUT,True);txt(52,y+12,n,14,GREEN if i==j else INK,i==j)
 txt(25,748,'調査対象',14,INK,True);txt(25,778,'12名 · 4インタビュー',12,MUT);txt(25,805,'設計モック / 合成データ',11,MUT)
 d.rectangle((1141,69,1440,864),fill=WHITE);line(1141,69,1141,864)
 txt(1160,100,'詳細 / 根拠',12,MUT,True);txt(1160,128,title,20,INK,True)
 txt(254,96,'リサーチ / '+N[i],12,MUT);txt(254,122,N[i],30,INK,True);txt(254,165,subs[i],13,MUT)
 box(1005,126,112,36,WHITE,LINE,7);txt(1022,137,'全参加者 ▼',12,GREEN,True)
 d.rectangle((0,865,1440,900),fill='#e6efeb');txt(25,877,'Research Editor / Design proposal',11,MUT);txt(1170,877,f'画面イメージ・実装前　 {i+1} / 8',11,MUT)
def save(i):im.save(out/f'{i+1:02d}-research-{S[i]}.png',optimize=True)
# questionnaire
base(0,'Q01 · 満足度')
for j,(l,v,a) in enumerate([('質問数','3','v1 確定'),('調査対象','12','参加者'),('Q01 回答','10/12','欠損 2名')]):metric(254+292*j,208,280,l,v,a)
y=panel(254,325,864,470,'質問票 v1')
for j,(a,b,c) in enumerate([('Q01','申請業務の使いやすさを評価してください','尺度 1–5 / 必須'),('Q02','申請業務で困難な点は何ですか？','自由記述'),('Q03','どのような改善を希望しますか？','自由記述')]):
 yy=y+j*102;line(270,yy,1100,yy);box(272,yy+19,63,48,LIGHT,LIGHT);txt(285,yy+32,a,15,GREEN,True);txt(353,yy+20,b,17,INK,True);txt(353,yy+49,c,13,MUT);txt(1070,yy+31,'›',23,MUT)
tag(275,720,'＋ 新しい質問（次版）');y=field(174,'質問形式','5段階評価');y=field(y,'選択肢','1 非常に不満\n2 不満\n3 普通\n4 満足\n5 非常に満足');y=field(y,'質問版','v1 · 確定済み');field(y,'変更','回答済みの版は変更せず改訂版を作成');save(0)
# interview
base(1,'根拠 E01');y=panel(254,208,222,590,'インタビュー')
for j in range(4):
 yy=y+j*76
 if j==0:box(265,yy,199,62,LIGHT,LIGHT)
 box(274,yy+12,37,37,'#d4e8df','#d4e8df',18);txt(280,yy+22,f'P0{j+1}',12,GREEN,True);txt(321,yy+12,f'参加者 P0{j+1}',14,INK,True);txt(321,yy+34,'記録あり',11,MUT)
y=panel(488,208,630,590,'P01 / インタビュー記録');txt(506,y,'SOURCE S01 · REV 1',11,MUT,True)
for k,(a,b) in enumerate([('00:00　聞き手','申請業務で困難な点は何ですか？'),('00:14　P01',Q[0]),('00:30　聞き手','改善を希望する点を教えてください。')]):
 yy=y+40+k*120
 if k==1:box(505,yy,595,107,LIGHT,LIGHT);d.rectangle((505,yy,509,yy+107),fill=GREEN)
 txt(523,yy+16,a,12,MUT,True);txt(523,yy+45,b,19,INK,k==1)
 if k==1:tag(523,yy+76,'E01 · 入力の重複')
tag(505,735,'＋ 選択範囲を根拠に追加');y=ev(1160,168,246,0);y=field(y,'出典','S01 / REV 1 / P01');y=field(y,'コード','再入力');y=field(y,'テーマ','入力の重複');field(y,'状態','支持・確認済み');save(1)
# affinity
base(2,'進捗の把握')
for j,t in enumerate(T):
 x=254+j*291;box(x,210,280,480,'#e9f0ed',LINE);txt(x+14,227,t,16,INK,True);tag(x+226,221,'2' if j==1 else '1');y=ev(x+12,268,256,j)
 if j==1:y=ev(x+12,y,256,3)
 box(x+12,y,256,42,'#f2f7f4',LINE);txt(x+18,y+13,'＋ 根拠を追加',13,GREEN)
y=panel(254,705,864,90,'未分類');txt(275,y,'未分類の根拠はありません',13,MUT);y=field(174,'発見 I02','承認の進捗が見えにくいという意見がある。');y=field(y,'支持 / 反証','1件 / 1件');y=ev(1160,y,246,1);y=ev(1160,y,246,3);field(y,'注意','反例を残したまま解釈する。');save(2)
# matrix
base(3,'P04 × 進捗の把握')
for j,(l,v,a) in enumerate([('聞き取り参加者','4','対象12名のうち'),('テーマ','3',''),('反証','1','E04')]):metric(254+292*j,208,280,l,v,a)
y=panel(254,325,864,465,'参加者 × テーマ')
xcols=[273,440,651,867];d.rectangle((270,y,1100,y+50),fill='#eaf2ee')
for x,s in zip(xcols,['参加者']+T):txt(x+10,y+15,s,15,GREEN,True)
for k,row in enumerate([['支持','—','—'],['—','支持','—'],['—','—','支持'],['—','反証','—']]):
 yy=y+50+k*70;line(270,yy,1100,yy);txt(283,yy+23,f'P0{k+1}',15,INK,True)
 for j,s in enumerate(row):
  x=xcols[j+1]+10
  if s!='—':tag(x,yy+20,s,AMBER if s=='反証' else LIGHT,BROWN if s=='反証' else GREEN)
  else:txt(x,yy+23,'— 言及なし',13,MUT)
tag(277,740,'支持');tag(344,740,'反証',AMBER,BROWN);txt(415,748,'— 言及なし（聞いたが根拠なし）。反証とは異なります。',12,MUT)
y=field(174,'判定','明示的な反証');y=ev(1160,y,246,3);y=field(y,'関連する発見','I02 · 進捗の把握');field(y,'観測範囲','インタビュー4名。全対象へ外挿しない。');save(3)
# dashboard
base(4,'集計条件')
for j,(l,v,a) in enumerate([('平均満足度','3.0','1–5尺度'),('有効回答','10/12','83.3%'),('欠損','2','16.7%')]):metric(254+292*j,208,280,l,v,a)
y=panel(254,325,864,340,'Q01 · 満足度の分布');txt(275,y,'有効回答 n = 10 · 単一選択',13,MUT)
for k,v in enumerate([1,3,2,3,1]):
 yy=y+39+k*47;txt(278,yy+2,str(k+1),16,INK,True);box(315,yy,620,24,'#edf2ef','#edf2ef',5);box(315,yy,620*v/10,24,'#2b8876','#2b8876',5);txt(950,yy+2,f'{v}名',15,INK,True);txt(1027,yy+3,f'{v*10}%',13,MUT)
y=panel(254,680,864,115,'回答状況');box(274,y,823,18,'#edc97e','#edc97e',5);box(274,y,686,18,'#2b8876','#2b8876',5);txt(274,y+29,'有効 10名  /  欠損 2名',12,MUT)
y=field(174,'対象','参加者 P01–P12');y=field(y,'質問','Q01 / 質問版 v1');y=field(y,'有効回答の定義','尺度1–5、1人1回答');y=field(y,'欠損の扱い','平均・分布から除外。対象数には含む。');field(y,'集計根拠','回答10件・欠損2件');save(4)
# journey
base(5,'02 · 承認待ち');y=panel(254,208,864,550,'申請業務のジャーニー')
cols=[270,376,618,860];d.rectangle((270,y,1100,y+50),fill='#eaf2ee')
for x,s in zip(cols,['観点','01 入力','02 承認待ち','03 結果確認']):txt(x+8,y+13,s,14,GREEN,True)
data=[['行動','申請内容を入力','承認を待つ','結果を確認'],['接点','申請フォーム','承認状況画面','通知'],['感情','未観測','未観測','未観測'],['ペイン','同じ内容を再入力\nE01','進捗が不明（反例）\nE02 / E04','重要通知を見落とす\nE03'],['改善機会','A01 入力の再利用','A02 進捗の可視化','A03 通知設定']]
for k,row in enumerate(data):
 yy=y+56+k*87;txt(278,yy+25,row[0],14,INK,True)
 for j,s in enumerate(row[1:]):
  x=cols[j+1];fill=AMBER if k==3 else LIGHT if k==4 else '#f1f5f3';box(x+2,yy,234,77,fill,fill,7);para(x+13,yy+16,s,210,14,BROWN if k==3 else GREEN if k==4 else INK,leading=5)
box(254,773,864,46,AMBER,AMBER);txt(273,787,'感情は未観測。推測値の曲線は表示していません。',13,BROWN)
y=field(174,'ペイン','承認の進捗が不明');y=ev(1160,y,246,1);y=ev(1160,y,246,3);y=field(y,'改善機会','A02 · 進捗の可視化');field(y,'注意','参加者による差があるため仮説として扱う。');save(5)
# persona
base(6,'ペルソナの根拠');box(254,208,864,145);box(276,230,100,100,LIGHT,LIGHT,50);txt(304,248,'◎',52,GREEN);tag(398,226,'仮説ペルソナ',AMBER,BROWN);txt(398,263,'申請業務の利用者',24,INK,True);txt(398,303,'聞き取り参加者4名。全12名を代表するとは限らない。',13,MUT)
for j,(title,body) in enumerate([('目的・ニーズ','申請を手戻りなく完了したい\n必要な情報をすぐ確認したい\n仮説 · E01 / E02'),('行動・課題','フォーム入力・承認待ち・通知確認\n再入力・進捗把握・通知の負担\nE01 / E02 / E03'),('反証・例外',''),('限界','聞き取り4名のみ。部門・申請頻度による差は未確認')]):
 x=254+(j%2)*438;yy=370+(j//2)*210;y=panel(x,yy,426,195,title)
 if j==2:ev(x+16,y,394,3)
 else:para(x+16,y,body,396,16,INK,leading=14)
y=field(174,'推定の範囲','定性インタビュー4名');y=field(y,'根拠','E01 / E02 / E03');y=field(y,'反証','E04 · 進捗を確認できている');y=field(y,'該当人数','4名（条件なし）');field(y,'代表性','未検証。属性による差を追加確認。');save(6)
# priority
base(7,'A01 · 入力の再利用');y=panel(254,208,864,404,'Impact × Effort（仮評価）')
x=320;yy=y+10;w=750;h=300
for j,(l,c) in enumerate([('優先候補',LIGHT),('計画検討','#f1f5f3'),('小改善','#f1f5f3'),('保留候補','#f9f1e0')]):
 xx=x+(j%2)*w/2;yyy=yy+(j//2)*h/2;d.rectangle((xx,yyy,xx+w/2,yyy+h/2),fill=c,outline=LINE);txt(xx+13,yyy+12,l,13,MUT)
for j,(a,b,col) in enumerate([(2,4,GREEN),(4,3,'#4a7197'),(3,2,'#7a679a')]):
 px=x+(a-.5)*w/5;py=yy+(5.5-b)*h/5;box(px-25,py-17,50,34,col,col,16);txt(px-15,py-9,f'A0{j+1}',13,WHITE,True)
txt(265,y+9,'影響度 ↑',12,MUT);txt(994,yy+h+10,'工数 →',12,MUT)
y=panel(254,627,864,204,'施策一覧')
for j,(s,a,b) in enumerate([('A01 入力の再利用','4','2'),('A02 進捗の可視化','3','4'),('A03 通知設定','2','3')]):
 h2=y+j*42;line(270,h2,1100,h2);txt(276,h2+10,s,14,INK,True);txt(676,h2+10,'影響 '+a,13,MUT);txt(795,h2+10,'工数 '+b,13,MUT);txt(932,h2+10,'確信度 未評価',13,MUT)
y=field(174,'発見','I01 · 入力の重複');y=ev(1160,y,246,0);y=field(y,'影響度 / 工数','4 / 2（人による仮評価）');y=field(y,'検証指標','重複入力回数 / 件');field(y,'基準値・目標','未測定 / 未設定');save(7)
print('Created 8 PNG design mockups in', out)
